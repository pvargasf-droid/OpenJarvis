"""Shared helper for loading MCP server tools from a TOML config blob.

Used by ``cli/ask.py``, ``cli/serve.py``, ``system/builder.py`` and
``server/agent_manager_routes.py`` so each call site doesn't reimplement
the server-config → transport → client → discovered-tools pipeline.

The returned tuple of ``(tools, clients)`` is load-bearing: the caller
MUST hold a reference to ``clients`` for as long as the tools are used,
otherwise the MCP transport sessions get garbage-collected and the
underlying HTTP connections close mid-execution (see #461 adversarial
review). The recommended pattern is to stash the client list on the
agent so they share its lifetime:

    tools, mcp_clients = load_mcp_tools_from_config(config.tools.mcp)
    agent = AgentCls(tools=tools, ...)
    agent._mcp_clients = mcp_clients   # keep transports alive
"""

from __future__ import annotations

import json
import logging
from collections import Counter
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional
from urllib.parse import urlsplit

if TYPE_CHECKING:
    from openjarvis.core.types import ToolSpec  # noqa: F401
    from openjarvis.mcp.client import MCPClient
    from openjarvis.tools._stubs import BaseTool

logger = logging.getLogger(__name__)

_MANAGED_REGISTRY_NAME = "mcp-managed.json"


def load_mcp_tools_from_config(
    mcp_cfg: Any,
    *,
    allowed_names: Optional[set[str]] = None,
    config_dir: Optional[Path] = None,
) -> tuple[list["BaseTool"], list["MCPClient"]]:
    """Load tools from every server in ``mcp_cfg.servers``.

    Returns ``(tools, clients)``. ``clients`` is the list of live
    ``MCPClient`` instances — keep a reference or the transports get
    GC'd. Failures in any single server are logged and that server is
    skipped; the rest are returned as a best-effort batch.

    ``servers`` is either inline JSON or a path to a JSON file, resolved
    exactly like ``SystemBuilder`` does via
    :func:`openjarvis.core.config.resolve_mcp_servers`. Relative paths are
    resolved against ``config_dir`` — pass ``config._config_dir`` — which
    defaults to the OpenJarvis home directory.

    ``allowed_names`` is an outer filter applied after each server's
    own include/exclude filter. Pass the caller's `--tools`/`enabled`
    list to honour CLI scoping; pass ``None`` to take every tool.

    Returns ``([], [])`` when mcp is disabled or no servers are
    configured — no exception, no warning.
    """
    # ``enabled`` and ``servers`` come from openjarvis.core.config's
    # MCPConfig dataclass; accept duck-typed equivalents for tests.
    enabled = getattr(mcp_cfg, "enabled", False)
    servers_blob = getattr(mcp_cfg, "servers", None)
    if not enabled or not servers_blob:
        return [], []

    try:
        if isinstance(servers_blob, str):
            from openjarvis.core.config import resolve_mcp_servers
            from openjarvis.core.paths import get_config_dir

            server_list = resolve_mcp_servers(
                servers_blob, config_dir or get_config_dir()
            )
        else:
            server_list = servers_blob
    except (OSError, UnicodeError, ValueError, TypeError) as exc:
        logger.warning("Failed to parse MCP servers config: %s", exc)
        return [], []
    if not isinstance(server_list, list):
        logger.warning(
            "MCP servers config is not a list (got %r) — skipping MCP discovery",
            type(server_list).__name__,
        )
        return [], []

    # Imported lazily so that `openjarvis.mcp.loader` can be imported
    # cheaply from CLI startup paths without dragging in the heavy MCP
    # client stack until something actually wants to discover tools.
    from openjarvis.mcp.client import MCPClient
    from openjarvis.mcp.transport import StdioTransport, StreamableHTTPTransport
    from openjarvis.tools.mcp_adapter import MCPToolProvider

    tools: list["BaseTool"] = []
    clients: list["MCPClient"] = []

    for server_cfg in server_list:
        try:
            cfg = json.loads(server_cfg) if isinstance(server_cfg, str) else server_cfg
            name = cfg.get("name", "<unnamed>")
            url = cfg.get("url")
            token = cfg.get("token")
            command = cfg.get("command", "")
            args = cfg.get("args", [])

            if url:
                transport = StreamableHTTPTransport(url=url, token=token)
            elif command:
                transport = StdioTransport(command=[command] + args)
            else:
                logger.warning(
                    "MCP server '%s' has neither 'url' nor 'command' — skipping",
                    name,
                )
                continue

            client = MCPClient(transport)
            try:
                client.initialize()
            except Exception:
                # Not yet in `clients`, so nothing else will ever close it
                # (and the underlying subprocess/connection pool) if we
                # don't do it here (#753).
                try:
                    client.close()
                except Exception as cleanup_exc:
                    # Cleanup is best-effort here.  Preserve the initialize()
                    # exception as the discovery failure while still making a
                    # failed cleanup visible to operators.
                    logger.warning(
                        "Failed to close MCP client for '%s' after "
                        "initialization failed: %s",
                        name,
                        cleanup_exc,
                        exc_info=True,
                    )
                raise
            clients.append(client)

            provider = MCPToolProvider(client)
            discovered = provider.discover()

            include_tools = set(cfg.get("include_tools", []))
            exclude_tools = set(cfg.get("exclude_tools", []))
            if include_tools:
                discovered = [t for t in discovered if t.spec.name in include_tools]
            if exclude_tools:
                discovered = [t for t in discovered if t.spec.name not in exclude_tools]
            if allowed_names:
                discovered = [t for t in discovered if t.spec.name in allowed_names]

            tools.extend(discovered)
            logger.info(
                "Discovered %d MCP tools from server '%s'", len(discovered), name
            )
        except Exception as exc:  # per-server isolation
            logger.warning(
                "Failed to discover MCP tools from '%s': %s",
                cfg.get("name", "<unnamed>") if "cfg" in locals() else "<unparsed>",
                exc,
            )
            continue

    return tools, clients


def load_managed_mcp_tools(
    registry_path: Optional[Path] = None,
    *,
    allowed_names: Optional[set[str]] = None,
    reserved_names: Optional[set[str]] = None,
) -> tuple[list["BaseTool"], list["MCPClient"]]:
    """Load explicitly enabled managed MCP grants from the private registry.

    The legacy ``config.tools.mcp.servers`` path intentionally retains its
    historical behavior. Entries in ``mcp-managed.json`` are a separate,
    default-deny contract: a record must be explicitly managed and enabled,
    have a non-empty grant list, and describe exactly one supported transport
    before any server connection is attempted.
    """
    if registry_path is None:
        from openjarvis.core.paths import get_config_dir

        registry_path = get_config_dir() / _MANAGED_REGISTRY_NAME

    try:
        raw_registry = Path(registry_path).read_text(encoding="utf-8")
    except FileNotFoundError:
        return [], []
    except (OSError, UnicodeError) as exc:
        logger.warning("Failed to read managed MCP registry: %s", exc)
        return [], []

    try:
        records = json.loads(raw_registry)
    except (json.JSONDecodeError, TypeError) as exc:
        logger.warning("Failed to parse managed MCP registry: %s", exc)
        return [], []
    if not isinstance(records, list):
        logger.warning("Managed MCP registry must be a JSON array")
        return [], []

    # Loading built-ins before validating managed grants prevents an external
    # server from shadowing an in-process tool with the same public name.
    import openjarvis.tools  # noqa: F401 -- register built-in tools
    from openjarvis.core.registry import ToolRegistry

    reserved = set(ToolRegistry.keys())
    if reserved_names is not None:
        reserved.update(reserved_names)

    candidates = []
    for record in records:
        if not isinstance(record, dict):
            continue
        if record.get("managed") is not True or record.get("enabled") is not True:
            continue

        server_id = record.get("id")
        name = record.get("name")
        grants = record.get("granted_tools")
        if (
            not isinstance(server_id, str)
            or not server_id.strip()
            or server_id != server_id.strip()
            or not isinstance(name, str)
            or not name.strip()
            or name != name.strip()
            or not isinstance(grants, list)
            or not grants
            or any(
                not isinstance(tool_name, str)
                or not tool_name.strip()
                or tool_name != tool_name.strip()
                for tool_name in grants
            )
            or len(set(grants)) != len(grants)
        ):
            logger.warning("Skipping managed MCP entry with invalid identity or grants")
            continue

        url = record.get("url")
        command = record.get("command")
        args = record.get("args", [])
        if "token" in record or "headers" in record or "env" in record:
            logger.warning("Skipping managed MCP entry containing unsupported secrets")
            continue
        if bool(url) == bool(command):
            logger.warning("Skipping managed MCP entry with invalid transport")
            continue
        if command:
            if (
                not isinstance(command, str)
                or not command.strip()
                or command != command.strip()
                or not isinstance(args, list)
                or any(not isinstance(arg, str) or arg != arg.strip() for arg in args)
            ):
                logger.warning("Skipping managed MCP entry with invalid stdio settings")
                continue
        else:
            parsed = urlsplit(url) if isinstance(url, str) else None
            if (
                parsed is None
                or parsed.scheme not in {"http", "https"}
                or not parsed.netloc
                or args not in (None, [])
            ):
                logger.warning("Skipping managed MCP entry with invalid HTTP settings")
                continue

        if reserved.intersection(grants):
            logger.warning("Skipping managed MCP entry that collides with a built-in tool")
            continue
        if allowed_names is not None:
            grants = [tool_name for tool_name in grants if tool_name in allowed_names]
            if not grants:
                continue

        candidates.append(
            {
                "id": server_id,
                "name": name,
                "url": url,
                "command": command,
                "args": args,
                "granted_tools": grants,
            }
        )

    id_counts = Counter(record["id"] for record in candidates)
    name_counts = Counter(record["name"] for record in candidates)
    grant_counts = Counter(
        tool_name for record in candidates for tool_name in record["granted_tools"]
    )
    managed_servers = []
    for record in candidates:
        if id_counts[record["id"]] != 1 or name_counts[record["name"]] != 1:
            logger.warning("Skipping duplicate managed MCP server identity")
            continue
        if any(grant_counts[tool_name] != 1 for tool_name in record["granted_tools"]):
            logger.warning("Skipping duplicate managed MCP tool grant")
            continue
        managed_servers.append(
            {
                "name": record["name"],
                "url": record["url"],
                "command": record["command"],
                "args": record["args"],
                "include_tools": record["granted_tools"],
            }
        )

    if not managed_servers:
        return [], []
    from types import SimpleNamespace

    tools, clients = load_mcp_tools_from_config(
        SimpleNamespace(enabled=True, servers=managed_servers)
    )
    discovered_counts = Counter(tool.spec.name for tool in tools)
    unique_tools = [
        tool
        for tool in tools
        if discovered_counts[tool.spec.name] == 1 and tool.spec.name not in reserved
    ]
    if len(unique_tools) != len(tools):
        logger.warning("Skipping duplicate or built-in managed MCP tool names")
    return unique_tools, clients
