use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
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
    (lower.starts_with("http://") || lower.starts_with("https://"))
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

#[cfg(test)]
mod tests {
    use super::{safe_url, validate_server, ManagedServer, ManagedServerRegistry};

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
}
