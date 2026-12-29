mod assets;
mod embed;
pub(crate) mod folders;
mod index;
mod notes;
pub(crate) mod recall;
mod scope;
pub(crate) mod service;
pub(crate) mod sharing;
pub(crate) mod tool;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[cfg(all(test, feature = "cpu-embeddings"))]
mod tests {
    use super::embed::*;
    fn report_memory(label: &str) {
        if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
            if let Some(rss) = status.lines().find(|s| s.starts_with("VmRSS:")) {
                println!("{label} {rss}");
            }
        }
    }
    #[test]
    #[ignore = "Requires the pinned Jina bundle in LMCODE_JINA_MODEL"]
    fn cpu_reference() {
        let dir = std::path::PathBuf::from(std::env::var_os("LMCODE_JINA_MODEL").unwrap());
        report_memory("Before load");
        let t = std::time::Instant::now();
        let mut cpu = Cpu::open(&dir, 2).unwrap();
        println!("Loaded {:?}", t.elapsed());
        let v = cpu
            .encode(&[
                "sort a list",
                "fn sorted(mut v: Vec<i32>) { v.sort(); }",
                "fn café() { println!(\"こんにちは\"); }",
            ])
            .unwrap();
        assert!(cpu.encode(&[""]).is_err());
        assert!(cpu.encode(&[&"code ".repeat(600)]).is_err());
        report_memory("After inference");
        drop(cpu);
        report_memory("After unloading");
        for (i, j, target) in [
            (0, 0, 1.0),
            (0, 1, 0.58592254),
            (0, 2, 0.00499985),
            (1, 2, 0.0480798),
        ] {
            let sim = v[i].iter().zip(&v[j]).map(|(a, b)| a * b).sum::<f32>();
            println!("sim {sim}");
            assert!((sim - target).abs() < 0.015);
        }
    }
}

#[cfg(all(test, feature = "cpu-embeddings"))]
mod benchmark;

#[cfg(all(test, feature = "cpu-embeddings"))]
mod evaluation;
#[cfg(test)]
mod integration;
#[cfg(test)]
mod regressions;
