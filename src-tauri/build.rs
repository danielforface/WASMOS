fn main() {
    println!("cargo:rerun-if-changed=../dist/shell");
    tauri_build::build()
}
