use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

const REGISTRY_FILE: &str = "mcp-managed.json";
static REGISTRY_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct ManagedServer {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub managed: bool,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub granted_tools: Vec<String>,
    #[serde(default)]
    pub discovered_tools: Vec<String>,
}

impl ManagedServer {
    pub(crate) fn stdio(name: &str, command: &str, args: Vec<String>) -> Self {
        Self {
            id: new_id(),
            name: name.trim().to_string(),
            command: command.trim().to_string(),
            args,
            url: String::new(),
            managed: true,
            enabled: false,
            granted_tools: Vec::new(),
            discovered_tools: Vec::new(),
        }
    }

    pub(crate) fn is_stdio(&self) -> bool {
        !self.command.is_empty() && self.url.is_empty()
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(transparent)]
pub(crate) struct ManagedServerRegistry {
    servers: Vec<ManagedServer>,
}

impl ManagedServerRegistry {
    fn load(path: &PathBuf) -> Result<Self, String> {
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "Managed MCP registry is invalid JSON".to_string()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err("Managed MCP registry could not be read".into()),
        }
    }

    fn persist(&self, path: &PathBuf) -> Result<(), String> {
        let parent = path
            .parent()
            .ok_or("Managed MCP registry path is invalid")?;
        fs::create_dir_all(parent).map_err(|_| "Managed MCP directory could not be created")?;
        let temp = parent.join(format!(".mcp-managed-{}.tmp", new_id()));
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| "Managed MCP registry could not be encoded")?;
        let result = (|| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(|_| "Managed MCP registry temporary file could not be created")?;
            file.write_all(&bytes)
                .map_err(|_| "Managed MCP registry could not be written")?;
            file.sync_all()
                .map_err(|_| "Managed MCP registry could not be synced")?;
            fs::rename(&temp, path).map_err(|_| "Managed MCP registry could not be replaced")?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }

    pub(crate) fn get(&self, id: &str) -> Option<&ManagedServer> {
        self.servers.iter().find(|s| s.id == id)
    }

    pub(crate) fn save(&mut self, mut server: ManagedServer) -> Result<(), String> {
        validate_server(&server)?;
        server.managed = true;
        if let Some(index) = self.servers.iter().position(|saved| saved.id == server.id) {
            let old = &self.servers[index];
            if old.command != server.command || old.args != server.args || old.url != server.url {
                server.enabled = false;
                server.granted_tools.clear();
                server.discovered_tools.clear();
            } else {
                server.enabled = old.enabled;
                server.granted_tools = old.granted_tools.clone();
                server.discovered_tools = old.discovered_tools.clone();
            }
            self.servers[index] = server;
        } else {
            server.enabled = false;
            server.granted_tools.clear();
            server.discovered_tools.clear();
            self.servers.push(server);
        }
        Ok(())
    }

    pub(crate) fn remove(&mut self, id: &str) {
        self.servers.retain(|s| s.id != id);
    }

    pub(crate) fn record_discovery(&mut self, id: &str, names: Vec<String>) -> Result<(), String> {
        let server = self
            .servers
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or("Managed MCP server was removed")?;
        server.discovered_tools = names;
        Ok(())
    }

    pub(crate) fn set_grants(
        &mut self,
        id: &str,
        enabled: bool,
        grants: Vec<String>,
    ) -> Result<(), String> {
        let server = self
            .servers
            .iter_mut()
            .find(|server| server.id == id)
            .ok_or("Managed MCP server was not found")?;
        if !enabled {
            server.enabled = false;
            server.granted_tools.clear();
            return Ok(());
        }
        if grants.is_empty()
            || grants.len() > server.discovered_tools.len()
            || grants
                .iter()
                .any(|name| !server.discovered_tools.contains(name))
        {
            return Err("Grants must be selected from tools discovered for this server".into());
        }
        let mut unique = grants.clone();
        unique.sort();
        unique.dedup();
        if unique.len() != grants.len() {
            return Err("Duplicate managed MCP grants are not allowed".into());
        }
        server.granted_tools = grants;
        server.enabled = true;
        Ok(())
    }
}

fn registry_path() -> PathBuf {
    if let Some(home) = std::env::var_os("OPENJARVIS_HOME") {
        return PathBuf::from(home).join(REGISTRY_FILE);
    }
    if let Some(data) = std::env::var_os("XDG_DATA_HOME") {
        return PathBuf::from(data).join("openjarvis").join(REGISTRY_FILE);
    }
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default()
        .join(".openjarvis")
        .join(REGISTRY_FILE)
}

fn with_registry<T>(
    update: impl FnOnce(&mut ManagedServerRegistry) -> Result<T, String>,
    write: bool,
) -> Result<T, String> {
    let lock = REGISTRY_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock
        .lock()
        .map_err(|_| "Managed MCP registry is busy".to_string())?;
    let path = registry_path();
    let mut registry = ManagedServerRegistry::load(&path)?;
    let result = update(&mut registry)?;
    if write {
        registry.persist(&path)?;
    }
    Ok(result)
}

fn validate_server(server: &ManagedServer) -> Result<(), String> {
    if server.id.trim().is_empty() || server.name.trim().is_empty() {
        return Err("Server name and ID are required".into());
    }
    if server.is_stdio() {
        if server.args.iter().any(|arg| looks_secret(arg)) {
            return Err("Secret-like command arguments are not allowed".into());
        }
    } else if !server.command.is_empty() || server.url.is_empty() || !safe_url(&server.url) {
        return Err("Use either a stdio command or a credential-free HTTP(S) URL".into());
    }
    if server.name.len() > 80
        || server.command.len() > 2048
        || server.url.len() > 2048
        || server.args.len() > 64
    {
        return Err("Managed MCP server settings exceed safe limits".into());
    }
    Ok(())
}

fn safe_url(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let authority = value
        .split_once("://")
        .map(|(_, rest)| rest.split('/').next().unwrap_or(""));
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && authority.is_some_and(|host| !host.is_empty() && !host.contains(char::is_whitespace))
        && !value.contains('@')
        && !value.contains('?')
        && !value.contains('#')
        && !lower.contains("token=")
        && !lower.contains("key=")
        && !lower.contains("secret=")
}

fn looks_secret(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    [
        "password",
        "passwd",
        "token",
        "secret",
        "api_key",
        "api-key",
        "apikey",
        "access_key",
        "credential",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
}

fn new_id() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "mcp-{nanos}-{}",
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}

fn parse_tool_names(body: &str) -> Result<Vec<String>, String> {
    let mut candidates = vec![body];
    if body.lines().any(|line| line.starts_with("data:")) {
        candidates = body
            .lines()
            .filter_map(|line| line.strip_prefix("data:").map(str::trim))
            .collect();
    }
    for candidate in candidates {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(candidate) else {
            continue;
        };
        let Some(tools) = value
            .get("result")
            .and_then(|r| r.get("tools"))
            .and_then(|t| t.as_array())
        else {
            continue;
        };
        if tools.len() > 256 {
            return Err("MCP server returned too many tools".into());
        }
        let mut names = Vec::with_capacity(tools.len());
        for tool in tools {
            let Some(name) = tool.get("name").and_then(|n| n.as_str()) else {
                return Err("MCP server returned a tool without a name".into());
            };
            if name.is_empty() || name.len() > 128 || names.iter().any(|existing| existing == name)
            {
                return Err("MCP server returned invalid or duplicate tool names".into());
            }
            names.push(name.to_string());
        }
        return Ok(names);
    }
    Err("MCP server did not return a tools/list result".into())
}

fn initialize_message() -> serde_json::Value {
    serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"OpenJarvis Desktop","version":"1.0"}
    }})
}

fn list_tools_message() -> serde_json::Value {
    serde_json::json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
}

fn selected_protocol_version(body: &str) -> Result<String, String> {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|json| {
            (json.get("id")?.as_u64()? == 1).then(|| {
                json.get("result")?
                    .get("protocolVersion")?
                    .as_str()
                    .map(str::to_string)
            })?
        })
        .ok_or_else(|| "MCP initialize response was invalid".into())
}

async fn discover_stdio(server: &ManagedServer) -> Result<Vec<String>, String> {
    use tokio::io::{AsyncWriteExt, BufReader};
    use tokio::process::Command;
    let mut child = Command::new(&server.command)
        .args(&server.args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "MCP command could not be started".to_string())?;
    let stdin = child
        .stdin
        .take()
        .ok_or("MCP command input is unavailable")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("MCP command output is unavailable")?;
    let mut writer = stdin;
    let mut reader = BufReader::new(stdout);
    let initialize = format!("{}\n", initialize_message());
    writer
        .write_all(initialize.as_bytes())
        .await
        .map_err(|_| "MCP initialize request failed".to_string())?;
    writer
        .flush()
        .await
        .map_err(|_| "MCP initialize request failed".to_string())?;
    let init_response = read_jsonrpc_line(&mut reader).await?;
    selected_protocol_version(&init_response)?;
    writer
        .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n")
        .await
        .map_err(|_| "MCP initialization failed".to_string())?;
    writer
        .write_all(format!("{}\n", list_tools_message()).as_bytes())
        .await
        .map_err(|_| "MCP tools/list request failed".to_string())?;
    writer
        .flush()
        .await
        .map_err(|_| "MCP tools/list request failed".to_string())?;
    let line = read_jsonrpc_line(&mut reader).await?;
    let names = parse_tool_names(&line)?;
    let _ = child.kill().await;
    Ok(names)
}

async fn read_jsonrpc_line<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
) -> Result<String, String> {
    use tokio::io::AsyncBufReadExt;
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(12), reader.read_line(&mut line))
        .await
        .map_err(|_| "MCP server timed out".to_string())?
        .map_err(|_| "MCP server response could not be read".to_string())?;
    if line.trim().is_empty() {
        return Err("MCP server returned an empty response".into());
    }
    Ok(line)
}

async fn http_post(
    client: &reqwest::Client,
    url: &str,
    body: serde_json::Value,
    session: Option<&str>,
    protocol_version: Option<&str>,
) -> Result<(String, Option<String>), String> {
    let mut request = client
        .post(url)
        .json(&body)
        .header("accept", "application/json, text/event-stream");
    if let Some(session) = session {
        request = request.header("mcp-session-id", session);
    }
    if let Some(version) = protocol_version {
        request = request.header("mcp-protocol-version", version);
    }
    let response = request
        .send()
        .await
        .map_err(|_| "MCP HTTP request failed".to_string())?;
    if !response.status().is_success() {
        return Err("MCP HTTP endpoint rejected the request".into());
    }
    let session = response
        .headers()
        .get("mcp-session-id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = response
        .text()
        .await
        .map_err(|_| "MCP HTTP response could not be read".to_string())?;
    Ok((body, session))
}

async fn discover_http(server: &ManagedServer) -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "MCP HTTP client could not be created".to_string())?;
    let (init_body, session) =
        http_post(&client, &server.url, initialize_message(), None, None).await?;
    if init_body.is_empty() {
        return Err("MCP HTTP initialize response was empty".into());
    }
    let version = selected_protocol_version(&init_body)?;
    let _ = http_post(
        &client,
        &server.url,
        serde_json::json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        session.as_deref(),
        Some(&version),
    )
    .await?;
    let (body, _) = http_post(
        &client,
        &server.url,
        list_tools_message(),
        session.as_deref(),
        Some(&version),
    )
    .await?;
    parse_tool_names(&body)
}

#[tauri::command]
pub(crate) async fn mcp_discover_tools(id: String) -> Result<Vec<String>, String> {
    let server = with_registry(
        |registry| {
            registry
                .get(&id)
                .cloned()
                .ok_or("Managed MCP server was not found".into())
        },
        false,
    )?;
    validate_server(&server)?;
    let names = if server.is_stdio() {
        discover_stdio(&server).await?
    } else {
        discover_http(&server).await?
    };
    with_registry(
        |registry| {
            let current = registry
                .get(&id)
                .ok_or("Managed MCP server was removed during discovery")?;
            if current.command != server.command
                || current.args != server.args
                || current.url != server.url
            {
                return Err(
                    "Managed MCP connection changed during discovery; retry explicitly".into(),
                );
            }
            registry.record_discovery(&id, names.clone())
        },
        true,
    )?;
    Ok(names)
}

#[tauri::command]
pub(crate) fn mcp_registry_list() -> Result<Vec<ManagedServer>, String> {
    with_registry(|registry| Ok(registry.servers.clone()), false)
}

#[tauri::command]
pub(crate) fn mcp_registry_save(server: ManagedServer) -> Result<(), String> {
    with_registry(|registry| registry.save(server), true)
}

#[tauri::command]
pub(crate) fn mcp_registry_remove(id: String) -> Result<(), String> {
    with_registry(
        |registry| {
            registry.remove(&id);
            Ok(())
        },
        true,
    )
}

#[tauri::command]
pub(crate) fn mcp_registry_set_grants(
    id: String,
    enabled: bool,
    granted_tools: Vec<String>,
) -> Result<(), String> {
    with_registry(
        |registry| registry.set_grants(&id, enabled, granted_tools),
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::{
        parse_tool_names, safe_url, validate_server, ManagedServer, ManagedServerRegistry,
    };

    #[test]
    fn new_records_are_disabled_and_ungranted() {
        let server = ManagedServer::stdio("pendientes", "/app/pendientes-mcp", vec![]);
        assert!(!server.enabled);
        assert!(server.granted_tools.is_empty());
        assert!(server.discovered_tools.is_empty());
    }

    #[test]
    fn editing_connection_revokes_previous_tool_grants() {
        let mut registry = ManagedServerRegistry::default();
        let mut server = ManagedServer::stdio("pendientes", "/app/pendientes-mcp", vec![]);
        server.enabled = true;
        server.granted_tools = vec!["pendientes_listar".into()];
        server.discovered_tools = vec!["pendientes_listar".into()];
        registry.save(server.clone()).unwrap();

        server.command = "/app/other-mcp".into();
        registry.save(server.clone()).unwrap();

        let saved = registry.get(&server.id).unwrap();
        assert!(!saved.enabled);
        assert!(saved.granted_tools.is_empty());
        assert!(saved.discovered_tools.is_empty());
    }

    #[test]
    fn ordinary_save_cannot_forge_discovery_or_change_existing_grants() {
        let mut registry = ManagedServerRegistry::default();
        let server = ManagedServer::stdio("pending", "/app/mcp", vec![]);
        let id = server.id.clone();
        registry.save(server).unwrap();
        registry
            .record_discovery(&id, vec!["pendientes_listar".into()])
            .unwrap();
        let stored = registry
            .servers
            .iter_mut()
            .find(|server| server.id == id)
            .unwrap();
        stored.enabled = true;
        stored.granted_tools = vec!["pendientes_listar".into()];

        let mut forged = registry.get(&id).unwrap().clone();
        forged.granted_tools = vec!["pendientes_crear".into()];
        forged.discovered_tools = vec!["pendientes_crear".into()];
        registry.save(forged).unwrap();

        let saved = registry.get(&id).unwrap();
        assert!(saved.enabled);
        assert_eq!(saved.granted_tools, ["pendientes_listar"]);
        assert_eq!(saved.discovered_tools, ["pendientes_listar"]);
    }

    #[test]
    fn grant_updates_require_discovered_names_and_disable_revokes_every_grant() {
        let mut registry = ManagedServerRegistry::default();
        let server = ManagedServer::stdio("pending", "/app/mcp", vec![]);
        let id = server.id.clone();
        registry.save(server).unwrap();
        registry
            .record_discovery(&id, vec!["pendientes_listar".into()])
            .unwrap();

        assert!(registry
            .set_grants(&id, true, vec!["pendientes_crear".into()])
            .is_err());
        assert!(!registry.get(&id).unwrap().enabled);
        registry
            .set_grants(&id, true, vec!["pendientes_listar".into()])
            .unwrap();
        assert!(registry.get(&id).unwrap().enabled);
        registry.set_grants(&id, false, vec![]).unwrap();
        assert!(!registry.get(&id).unwrap().enabled);
        assert!(registry.get(&id).unwrap().granted_tools.is_empty());
    }

    #[test]
    fn discovery_is_metadata_only_and_does_not_enable_or_grant() {
        let mut registry = ManagedServerRegistry::default();
        let server = ManagedServer::stdio("pendientes", "/app/pendientes-mcp", vec![]);
        let id = server.id.clone();
        registry.save(server).unwrap();

        registry
            .record_discovery(&id, vec!["pendientes_listar".into()])
            .unwrap();

        let saved = registry.get(&id).unwrap();
        assert!(!saved.enabled);
        assert!(saved.granted_tools.is_empty());
        assert_eq!(saved.discovered_tools, ["pendientes_listar"]);
    }

    #[test]
    fn credentials_and_secret_like_arguments_are_rejected() {
        let mut server = ManagedServer::stdio("pending", "/app/mcp", vec!["--api-key=abc".into()]);
        assert!(validate_server(&server).is_err());
        server.args.clear();
        server.command.clear();
        server.url = "https://user:pass@127.0.0.1/mcp".into();
        assert!(validate_server(&server).is_err());
        assert!(!safe_url("http://127.0.0.1/mcp?token=x"));
    }

    #[test]
    fn registry_round_trip_uses_the_shared_top_level_array_schema() {
        let path = std::env::temp_dir().join(format!("mcp-registry-test-{}.json", super::new_id()));
        let mut registry = ManagedServerRegistry::default();
        registry
            .save(ManagedServer::stdio("pending", "/app/mcp", vec![]))
            .unwrap();
        registry.persist(&path).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(serde_json::from_slice::<serde_json::Value>(&bytes)
            .unwrap()
            .is_array());
        let loaded = ManagedServerRegistry::load(&path).unwrap();
        assert_eq!(loaded.servers.len(), 1);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn discovery_parses_only_tool_names_from_json_rpc_or_sse() {
        let json = r#"{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"pendientes_listar","description":"private description"}]}}"#;
        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"pendientes_listar\"}]}}\n\n";
        assert_eq!(parse_tool_names(json).unwrap(), ["pendientes_listar"]);
        assert_eq!(parse_tool_names(sse).unwrap(), ["pendientes_listar"]);
    }

    #[test]
    fn discovery_rejects_missing_or_duplicate_tool_names() {
        assert!(parse_tool_names("{}").is_err());
        let duplicate = r#"{"result":{"tools":[{"name":"x"},{"name":"x"}]}}"#;
        assert!(parse_tool_names(duplicate).is_err());
    }

    #[tokio::test]
    async fn one_shot_stdio_discovery_initializes_then_lists_names() {
        let script = r#"while IFS= read -r request; do case "$request" in *'"id":1'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"fixture","version":"1"}}}';; *tools/list*) echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"pendientes_listar"}]}}';; esac; done"#;
        let server = ManagedServer::stdio("fixture", "/bin/sh", vec!["-c".into(), script.into()]);
        assert_eq!(
            super::discover_stdio(&server).await.unwrap(),
            ["pendientes_listar"]
        );
    }
}
