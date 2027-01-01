//! Gives the program its icon and version in Windows.

fn main() {
    println!("cargo:rerun-if-changed=icon.ico");
    winresource::WindowsResource::new()
        .set_icon("icon.ico")
        .set("ProductName", "Pikov LiveSTT")
        .set("FileDescription", "Pikov LiveSTT")
        .compile()
        .expect("the icon could not be put into the program");
}
