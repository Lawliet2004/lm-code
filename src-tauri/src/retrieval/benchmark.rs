//! Local benchmark on a frozen set of source paths, isolated from app and user data.
use super::{
    embed::{Cpu, Encoder},
    index,
    scope::Scope,
};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    time::Instant,
};

fn latency(values: &mut [f64]) -> (f64, f64) {
    values.sort_by(f64::total_cmp);
    (
        values[values.len() / 2],
        values[(values.len() * 95).div_ceil(100) - 1],
    )
}

#[test]
#[ignore = "Requires LMCODE_JINA_MODEL, runs real CPU inference"]
fn local_benchmark() {
    let model = PathBuf::from(std::env::var_os("LMCODE_JINA_MODEL").unwrap());
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("project");
    std::fs::create_dir(&root).unwrap();
    let labels = include_str!("../../../benchmarks/retrieval/queries.tsv")
        .lines()
        .map(|s| s.split_once('\t').unwrap())
        .collect::<Vec<_>>();
    assert_eq!(labels.len(), 60);
    assert_eq!(
        labels.iter().map(|q| q.0).collect::<BTreeSet<_>>().len(),
        20
    );
    let validation = include_str!("../../../benchmarks/retrieval/validation.tsv")
        .lines()
        .map(|line| line.split_once('\t').unwrap())
        .collect::<Vec<_>>();
    assert_eq!(validation.len(), 30);
    let files: BTreeSet<_> = labels.iter().chain(&validation).map(|l| l.0).collect();
    let mut manifest = String::new();
    for file in &files {
        let source = if file.starts_with(char::is_uppercase) {
            format!("../src/components/{file}.tsx")
        } else {
            format!("src/{file}.rs")
        };
        let data = std::fs::read(&source).unwrap();
        manifest.push_str(&index::digest(&data));
        std::fs::write(root.join(Path::new(&source).file_name().unwrap()), data).unwrap();
    }
    println!(
        "snapshot={} pid={}",
        index::digest(&manifest),
        std::process::id()
    );
    let mut scope = Scope::open(
        root.to_str().unwrap(),
        Default::default(),
        Default::default(),
    )
    .unwrap();
    let file = fixture.path().join("index.db");
    let mut db = index::open(&file).unwrap();
    let start = Instant::now();
    let mut cpu = Cpu::open(&model, 2).unwrap();
    println!("cold load {:?}", start.elapsed());
    let start = Instant::now();
    let stats = index::build(&mut db, &mut scope, &mut cpu, |_| Ok(())).unwrap();
    println!(
        "build {stats:?} {:?}, bytes {}",
        start.elapsed(),
        file.metadata().unwrap().len()
    );
    assert_eq!(stats.files, files.len());
    let start = Instant::now();
    let again = index::build(&mut db, &mut scope, &mut cpu, |_| Ok(())).unwrap();
    println!("rescan {:?} embeddings {}", start.elapsed(), again.embedded);
    assert_eq!(again.embedded, 0);
    println!("Base set (40 behavior, 20 identifier)");
    score(&db, &mut scope, &mut cpu, &labels);
    println!("Validation (20 behavior, 10 identifier)");
    score(&db, &mut scope, &mut cpu, &validation);
    for q in include_str!("../../../benchmarks/retrieval/negatives.txt").lines() {
        let v = cpu.encode(&[q]).unwrap();
        let lexical = index::query(&db, &mut scope, q, None).unwrap();
        let hybrid = index::query(&db, &mut scope, q, Some(&v[0])).unwrap();
        println!(
            "negative {q} results lexical={} hybrid={}",
            lexical.hits.len(),
            hybrid.hits.len()
        );
    }
    // Repeat the real vector corpus to measure exhaustive scan cost at scale.
    // No relevance claims for this synthetic portion.
    for n in [10000, 50000] {
        let current: usize = db
            .query_row("SELECT count(*) FROM chunks", [], |r| r.get::<_, u32>(0))
            .unwrap() as usize;
        db.execute(
            "WITH RECURSIVE seq(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seq WHERE x<?)
        INSERT INTO chunks(path,start,end,line,last,symbol,hash,vector)
        SELECT path,start,end,line,last,symbol,hash,vector FROM seq JOIN chunks ON id=(x-1)%?+1",
            rusqlite::params![(n - current) as i64, stats.chunks as i64],
        )
        .unwrap();
        let mut times = vec![];
        for (_, q) in labels.iter().take(20) {
            let start = Instant::now();
            let vector = cpu.encode(&[q]).unwrap();
            index::query(&db, &mut scope, q, Some(&vector[0])).unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.);
        }
        println!(
            "{n} vectors + original FTS corpus p50/p95 {:?} ms",
            latency(&mut times)
        );
    }
    drop(cpu);
    for threads in [1, 2] {
        let mut cpu = Cpu::open(&model, threads).unwrap();
        let mut times = vec![];
        for (_, q) in labels.iter().take(20) {
            let start = Instant::now();
            cpu.encode(&[q]).unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.);
        }
        println!(
            "threads={threads} embedding p50/p95 {:?} ms",
            latency(&mut times)
        );
    }
}

fn score(db: &rusqlite::Connection, scope: &mut Scope, cpu: &mut Cpu, labels: &[(&str, &str)]) {
    let mut timing = vec![];
    let mut lex = vec![];
    let mut hits = [[0; 2]; 2];
    let mut mrr = [0.; 2];
    for (i, (target, q)) in labels.iter().enumerate() {
        let mut ranks = [0; 2];
        for variant in 0..2 {
            let start = Instant::now();
            let v = (variant == 1).then(|| cpu.encode(&[q]).unwrap().remove(0));
            let r = index::query(db, scope, q, v.as_deref()).unwrap();
            let elapsed = start.elapsed().as_secs_f64() * 1000.;
            if variant == 0 {
                lex.push(elapsed)
            } else {
                timing.push(elapsed)
            }
            let mut seen = BTreeSet::new();
            if let Some(pos) = r
                .hits
                .iter()
                .map(|h| h.path.split('.').next().unwrap())
                .filter(|p| seen.insert(*p))
                .position(|p| p == *target)
            {
                if pos < 5 {
                    hits[variant][usize::from(i % 3 == 2)] += 1;
                }
                mrr[variant] += 1. / (pos + 1) as f64;
                ranks[variant] = pos + 1;
            }
        }
        println!("query {} lexical/hybrid {:?}", i + 1, ranks);
    }
    println!(
        "hits@5 [behavior, identifier] {hits:?} MRR@8 {:?} lexical {:?} hybrid {:?} ms",
        mrr.map(|v| v / labels.len() as f64),
        latency(&mut lex),
        latency(&mut timing)
    );
}
