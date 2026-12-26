mod analysis;
mod http;
mod library;
mod store;

#[path = "../../dj/src/decode.rs"]
#[allow(dead_code)]
mod decode;
#[path = "../../dj/src/dsp.rs"]
#[allow(dead_code)]
mod dsp;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::library::Library;

pub struct Config {
    pub roots: Vec<PathBuf>,
    pub port: u16,
    pub bind: String,
    pub data: PathBuf,
    pub key: Option<String>,
    pub name: String,
    pub analysis: bool,
    pub rescan_minutes: u64,
}

const USAGE: &str = "usage: mplay3r-server --music <folder> [--music <folder>...] [--port 8723] [--bind 0.0.0.0] [--data <folder>] [--key <secret>] [--name <name>] [--no-analysis] [--rescan-minutes 30]";

fn parse_args() -> Result<Config, String> {
    let mut roots = Vec::new();
    let mut port = 8723u16;
    let mut bind = "0.0.0.0".to_string();
    let mut data: Option<PathBuf> = None;
    let mut key = std::env::var("MPLAY3R_KEY").ok().filter(|k| !k.is_empty());
    let mut name: Option<String> = None;
    let mut analysis = true;
    let mut rescan_minutes = 30u64;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = |what: &str| args.next().ok_or_else(|| format!("{arg} needs {what}"));
        match arg.as_str() {
            "--music" | "-m" => roots.push(PathBuf::from(value("a folder")?)),
            "--port" | "-p" => port = value("a number")?.parse().map_err(|_| "--port needs a number")?,
            "--bind" => bind = value("an address")?,
            "--data" => data = Some(PathBuf::from(value("a folder")?)),
            "--key" => key = Some(value("a key")?).filter(|k| !k.is_empty()),
            "--name" => name = Some(value("a name")?),
            "--no-analysis" => analysis = false,
            "--rescan-minutes" => {
                rescan_minutes = value("a number")?.parse().map_err(|_| "--rescan-minutes needs a number")?
            }
            "--help" | "-h" => return Err(USAGE.into()),
            other => return Err(format!("unknown option {other}\n{USAGE}")),
        }
    }
    if roots.is_empty() {
        return Err(format!("give at least one --music folder\n{USAGE}"));
    }
    for r in &roots {
        if !r.exists() {
            eprintln!("note: {} does not exist yet; will scan it once it appears", r.display());
        } else if !r.is_dir() {
            return Err(format!("{} is not a folder", r.display()));
        }
    }
    let data = data.unwrap_or_else(default_data_dir);
    let name = name.unwrap_or_else(|| {
        std::env::var("HOSTNAME")
            .or_else(|_| std::env::var("COMPUTERNAME"))
            .ok()
            .or_else(|| std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "MPlay3r server".into())
    });
    Ok(Config { roots, port, bind, data, key, name, analysis, rescan_minutes })
}

fn default_data_dir() -> PathBuf {
    [("XDG_DATA_HOME", "mplay3r-server"), ("HOME", ".local/share/mplay3r-server"), ("APPDATA", "mplay3r-server")]
        .into_iter()
        .find_map(|(var, dir)| Some(PathBuf::from(std::env::var_os(var).filter(|v| !v.is_empty())?).join(dir)))
        .unwrap_or_else(|| "mplay3r-data".into())
}

fn main() {
    let config = match parse_args() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };
    if let Err(e) = std::fs::create_dir_all(&config.data) {
        eprintln!("cannot create {}: {e}", config.data.display());
        std::process::exit(1);
    }

    let config = Arc::new(config);
    let lib = Arc::new(Library::open(config.clone()));
    println!(
        "MPlay3r server \"{}\" ({} tracks known), data in {}",
        config.name,
        lib.track_count(),
        config.data.display()
    );

    {
        let lib = lib.clone();
        let every = Duration::from_secs(config.rescan_minutes.max(1) * 60);
        std::thread::Builder::new()
            .name("scan".into())
            .spawn(move || loop {
                lib.scan();
                lib.wait_for_rescan(every);
            })
            .expect("scan thread");
    }
    if config.analysis {
        let lib = lib.clone();
        std::thread::Builder::new()
            .name("analysis".into())
            .spawn(move || analysis::run(lib))
            .expect("analysis thread");
    }

    if let Err(e) = http::serve(&config, &lib) {
        eprintln!("server stopped: {e}");
        std::process::exit(1);
    }
}
