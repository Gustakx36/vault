// Recursos do Vault.exe: ícone (o "V" do app Android, PNG dentro de um .ico), manifesto
// (sem pedir administrador, DPI por monitor) e a ficha de versão completa. Executável sem
// ficha e sem manifesto é um dos sinais que o antivírus usa para desconfiar de um programa novo.
fn main() {
    println!("cargo:rerun-if-changed=assets/icon.png");
    println!("cargo:rerun-if-changed=assets/vault.manifest");
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let png = std::fs::read("assets/icon.png").expect("assets/icon.png");
    let (w, h) = (u32::from_be_bytes(png[16..20].try_into().unwrap()), u32::from_be_bytes(png[20..24].try_into().unwrap()));
    let mut ico = Vec::with_capacity(22 + png.len());
    ico.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
    ico.push(if w >= 256 { 0 } else { w as u8 });
    ico.push(if h >= 256 { 0 } else { h as u8 });
    ico.extend_from_slice(&[0, 0, 1, 0, 32, 0]);
    ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes());
    ico.extend_from_slice(&png);
    let out = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("vault.ico");
    std::fs::write(&out, ico).unwrap();

    let version = env!("CARGO_PKG_VERSION");
    let mut parts = version.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    let (a, b, c) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    let packed = (a << 48) | (b << 32) | (c << 16);

    let mut res = winresource::WindowsResource::new();
    res.set_icon(out.to_str().unwrap());
    res.set_manifest_file("assets/vault.manifest");
    res.set_version_info(winresource::VersionInfo::FILEVERSION, packed);
    res.set_version_info(winresource::VersionInfo::PRODUCTVERSION, packed);
    res.set("CompanyName", "Cutwise");
    res.set("ProductName", "Vault");
    res.set("FileDescription", "Vault - filmes e séries");
    res.set("InternalName", "vault");
    res.set("OriginalFilename", "Vault.exe");
    res.set("LegalCopyright", "Copyright (c) 2026 Cutwise");
    res.set("FileVersion", version);
    res.set("ProductVersion", version);
    res.set("Comments", "https://nexus.cutwise.site");
    res.compile().expect("recursos do Windows");
}
