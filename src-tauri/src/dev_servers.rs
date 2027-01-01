//! Programs of the open project that answer on this computer, such as `vite`.
//! Nothing is sent to them. Only the system's own list of open ports is read.
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    port: u16,
    name: String,
    pid: u32,
    url: String,
    folder: String,
}

/// Ports that programs of this user listen on, with their process.
#[cfg(target_os = "linux")]
fn listening() -> Vec<(u16, u32)> {
    let mut sockets = BTreeMap::new();
    for table in ["/proc/net/tcp", "/proc/net/tcp6"] {
        for (inode, port) in std::fs::read_to_string(table).unwrap_or_default().lines().skip(1).filter_map(socket) {
            sockets.insert(inode, port);
        }
    }
    let mut found = Vec::new();
    for process in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = process.file_name().to_str().and_then(|name| name.parse::<u32>().ok()) else { continue };
        // Other people's processes cannot be read, and are not wanted here.
        for file in std::fs::read_dir(process.path().join("fd")).into_iter().flatten().flatten() {
            let Ok(target) = std::fs::read_link(file.path()) else { continue };
            let inode = target.to_str().and_then(|text| text.strip_prefix("socket:[")?.strip_suffix(']')?.parse::<u64>().ok());
            if let Some(port) = inode.and_then(|inode| sockets.get(&inode)) {
                found.push((*port, pid));
            }
        }
    }
    found
}
/// One line of `/proc/net/tcp` that listens and can be reached from here.
#[cfg(any(target_os = "linux", test))]
fn socket(line: &str) -> Option<(u64, u16)> {
    let fields: Vec<&str> = line.split_whitespace().collect();
    let (_, port) = fields.get(1)?.split_once(':')?;
    (*fields.get(3)? == "0A").then_some(())?;
    Some((fields.get(9)?.parse().ok()?, u16::from_str_radix(port, 16).ok()?))
}

#[cfg(target_os = "macos")]
fn listening() -> Vec<(u16, u32)> {
    let said = std::process::Command::new("/usr/sbin/lsof").args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]).output();
    said.map(|said| lsof(&String::from_utf8_lossy(&said.stdout))).unwrap_or_default()
}
/// `p` lines name a process and the `n` lines after it are its addresses.
#[cfg(any(target_os = "macos", test))]
fn lsof(text: &str) -> Vec<(u16, u32)> {
    let mut pid = 0;
    let mut found = Vec::new();
    for line in text.lines() {
        if let Some(next) = line.strip_prefix('p').and_then(|text| text.parse().ok()) {
            pid = next;
        } else if let Some(port) = line.strip_prefix('n').and_then(|text| text.rsplit_once(':')).and_then(|(_, port)| port.parse().ok()) {
            found.push((port, pid));
        }
    }
    found
}

#[cfg(windows)]
fn listening() -> Vec<(u16, u32)> {
    use std::os::windows::process::CommandExt;
    let said = std::process::Command::new("netstat").args(["-ano", "-p", "TCP"]).creation_flags(0x08000000).output();
    said.map(|said| netstat(&String::from_utf8_lossy(&said.stdout))).unwrap_or_default()
}
/// The word for the state is translated, so a listening line is known by its
/// open other end.
#[cfg(any(windows, test))]
fn netstat(text: &str) -> Vec<(u16, u32)> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            let [_, here, there, .., pid] = fields[..] else { return None };
            matches!(there, "0.0.0.0:0" | "[::]:0").then_some(())?;
            Some((here.rsplit_once(':')?.1.parse().ok()?, pid.parse().ok()?))
        })
        .collect()
}

/// `vite` for `node /work/web/node_modules/.bin/vite --port 5173`.
fn title(name: &str, command: &[String]) -> String {
    let base = name.trim_end_matches(".exe");
    if !["node", "bun", "deno", "python", "python3", "ruby", "MainThread"].iter().any(|runtime| base.starts_with(runtime)) {
        return base.into();
    }
    let script = command.iter().skip(1).find(|part| !part.starts_with('-')).map(|part| part.replace('\\', "/"));
    let Some(script) = script else { return base.into() };
    // `node_modules/next/dist/bin/next` and `node_modules/.bin/next` are both next.
    if let Some((_, inside)) = script.rsplit_once("node_modules/") {
        let mut parts = inside.split('/').filter(|part| *part != ".bin");
        let first = parts.next().unwrap_or_default();
        return if first.starts_with('@') { format!("{first}/{}", parts.next().unwrap_or_default()) } else { first.trim_end_matches(".js").into() };
    }
    let file = script.rsplit('/').next().unwrap_or_default();
    if file.is_empty() { base.into() } else { format!("{base} {file}") }
}

fn servers(root: &Path) -> Vec<Server> {
    let Ok(root) = std::fs::canonicalize(root) else { return Vec::new() };
    let mut ports: BTreeMap<u16, u32> = BTreeMap::new();
    for (port, pid) in listening() {
        // Below 1024 are system services.
        if port >= 1024 && pid != std::process::id() {
            ports.entry(port).or_insert(pid);
        }
    }
    if ports.is_empty() {
        return Vec::new();
    }
    let pids: Vec<_> = ports.values().map(|pid| Pid::from_u32(*pid)).collect();
    let Ok(mut system) = System::new() else { return Vec::new() };
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always).with_cmd(UpdateKind::Always));
    ports
        .into_iter()
        .filter_map(|(port, pid)| {
            let process = system.process(Pid::from_u32(pid))?;
            let folder: PathBuf = std::fs::canonicalize(process.cwd()?).ok()?;
            folder.starts_with(&root).then_some(())?;
            let command: Vec<String> = process.cmd().iter().map(|part| part.to_string_lossy().into_owned()).collect();
            Some(Server { port, name: title(&process.name().to_string_lossy(), &command), pid, url: format!("http://localhost:{port}"), folder: folder.to_string_lossy().into_owned() })
        })
        .take(12)
        .collect()
}

#[tauri::command(async)]
pub fn dev_servers(root: Option<String>) -> Vec<Server> {
    root.filter(|root| !root.is_empty()).map(|root| servers(Path::new(&root))).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_each_system_prints() {
        assert_eq!(socket("   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 81234 1 0000 100 0 0 10 0"), Some((81234, 5173)));
        assert_eq!(socket("   1: 0100007F:1435 0100007F:C001 01 00000000:00000000 00:00000000 00000000  1000        0 81235 1"), None);
        assert_eq!(lsof("p412\nf22\nn127.0.0.1:5173\nf23\nn[::1]:5173\np900\nn*:3000\n"), [(5173, 412), (5173, 412), (3000, 900)]);
        assert_eq!(netstat("\nAktive Verbindungen\n\n  Proto  Lokale Adresse  Remoteadresse  Status  PID\n  TCP    0.0.0.0:3000    0.0.0.0:0      ABHÖREN         4120\n  TCP    [::1]:5173      [::]:0         LISTENING       77\n  TCP    127.0.0.1:50000 127.0.0.1:3000 HERGESTELLT     9\n"), [(3000, 4120), (5173, 77)]);
    }

    #[test]
    fn names_a_server_by_its_tool() {
        let words = |text: &str| text.split(' ').map(String::from).collect::<Vec<_>>();
        assert_eq!(title("node", &words("node /w/node_modules/.bin/vite --port 5173")), "vite");
        assert_eq!(title("node.exe", &words("node C:\\w\\node_modules\\next\\dist\\bin\\next dev")), "next");
        assert_eq!(title("node", &words("node /w/node_modules/@angular/cli/bin/ng.js serve")), "@angular/cli");
        assert_eq!(title("node", &words("node --watch server.js")), "node server.js");
        assert_eq!(title("python3", &words("python3 -m http.server")), "python3 http.server");
        assert_eq!(title("caddy", &words("caddy run")), "caddy");
    }

    #[test]
    #[ignore = "Requires permitted loopback sockets"]
    fn finds_only_what_runs_in_the_project() {
        let project = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let python = |folder: &Path| std::process::Command::new("python3").args(["-m", "http.server", "0", "--bind", "127.0.0.1"]).current_dir(folder).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap();
        let (mut here, mut there) = (python(project.path()), python(other.path()));
        let found = (0..50).find_map(|_| {
            std::thread::sleep(std::time::Duration::from_millis(100));
            Some(servers(project.path())).filter(|found| !found.is_empty())
        });
        for child in [&mut here, &mut there] {
            let _ = child.kill();
            let _ = child.wait();
        }
        let found = found.unwrap();
        assert_eq!((found.len(), found[0].pid), (1, here.id()));
    }
}
