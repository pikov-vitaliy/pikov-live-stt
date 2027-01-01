//! Gives the program its icons and version in Windows.

fn main() {
    println!("cargo:rerun-if-changed=icon.ico");
    println!("cargo:rerun-if-changed=recording.ico");
    winresource::WindowsResource::new()
        .set_icon("icon.ico")
        .set_icon_with_id("recording.ico", "2")
        .set("ProductName", "Pikov LiveSTT")
        .set("FileDescription", "Pikov LiveSTT")
        .compile()
        .expect("the icon could not be put into the program");
}
