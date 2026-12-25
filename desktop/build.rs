use std::{
    env, fs,
    io::{self, Write},
    os::windows::fs::MetadataExt,
    path::Path,
};

mod icon;

// Walk only this build's distribution. Following a junction could silently pack
// unrelated files from the build machine into the executable.
fn collect(root: &Path, path: &Path, files: &mut Vec<String>) -> io::Result<()> {
    const REPARSE_POINT: u32 = 0x400;
    let meta = fs::symlink_metadata(path)?;
    if meta.file_attributes() & REPARSE_POINT != 0 {
        return Err(io::Error::other(format!(
            "refusing reparse point {}",
            path.display()
        )));
    }
    if meta.is_dir() {
        for entry in fs::read_dir(path)? {
            collect(root, &entry?.path(), files)?;
        }
    } else if meta.is_file() {
        let name = path
            .strip_prefix(root)
            .unwrap()
            .to_str()
            .ok_or_else(|| io::Error::other("asset name must be Unicode"))?
            .replace('\\', "/");
        files.push(name);
    }
    Ok(())
}

fn main() -> io::Result<()> {
    let root = Path::new("../app/dist");
    for input in ["../app/dist", "build.rs", "icon.rs", "app.manifest"] {
        println!("cargo:rerun-if-changed={input}");
    }
    assert!(
        root.join("index.html").is_file(),
        "Run pnpm build in app first"
    );
    let out = env::var_os("OUT_DIR").unwrap();
    let out = Path::new(&out);
    let mut files = Vec::new();
    collect(root, root, &mut files)?;
    files.sort_unstable();
    let mut source = fs::File::create(out.join("assets.rs"))?;
    writeln!(source, "static ASSETS: &[(&str, &[u8])] = &[")?;
    for key in files {
        let relative = format!("/../app/dist/{key}");
        writeln!(
            source,
            r#"({key:?}, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), {relative:?}))),"#
        )?;
    }
    writeln!(source, "];")?;
    let file = out.join("isotopia.ico");
    icon::write(&file)?;
    tauri_winres::WindowsResource::new()
        .set_icon(file.to_str().unwrap())
        .set("ProductName", "Isotopia")
        .set("OriginalFilename", "Isotopia.exe")
        .set_manifest_file("app.manifest")
        .compile()
}
