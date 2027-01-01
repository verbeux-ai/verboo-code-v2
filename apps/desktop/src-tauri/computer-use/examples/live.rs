//! Drives one application from a terminal: `live windows`, `live find NAME`, `live open NAME`, `live do APP ACTION...`.
//! Actions are the JSON the Host sends. They move the pointer and type in the named application.
//! `live wait APP` ends when the person at the computer changed something.
//! `screen` in place of APP names the main screen. On a Wayland desktop `live share` asks for the screen first,
//! and VERBOO_SCREEN_CHOICE names the file that keeps the answer.
use verboo_computer_use::{act, access, capture, find_app, open_app, wait, windows, Action, View, Window};

fn target(name: &str) -> Window {
    let list = windows().expect("windows");
    let item = list.into_iter().find(|item| if name == "screen" { item.window.screen } else { item.window.app.eq_ignore_ascii_case(name) });
    item.expect("window").window
}

fn save(name: &str, view: &View) {
    use base64::Engine;
    if let Some(image) = &view.image {
        let data = base64::engine::general_purpose::STANDARD.decode(&image.data).expect("base64");
        std::fs::write(name, data).expect("capture file");
        println!("{name}: {}x{}", image.width, image.height);
    }
}

fn run() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let stop = || false;
    #[cfg(target_os = "linux")]
    if let Some(file) = std::env::var_os("VERBOO_SCREEN_CHOICE") {
        verboo_computer_use::prepare(file.into(), Box::new(|| println!("the user ended sharing")));
    }
    println!("{:?}", access());
    match arguments.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["windows"] => {
            for item in windows().expect("windows") {
                println!("{} {} [{}] {}x{} blocked={}", item.window.id, item.window.app, item.window.app_id, item.window.width, item.window.height, item.blocked);
            }
        }
        ["find", name] => println!("{:?}", find_app(name)),
        ["open", name] => println!("{:?}", find_app(name).and_then(|app| open_app(&app, &stop))),
        ["capture", name] => {
            save("capture.jpg", &capture(&target(name), &stop, &|_| {}).expect("capture"));
        }
        ["do", name, steps @ ..] => {
            let mut view = capture(&target(name), &stop, &|_| {}).expect("capture");
            save("step-0.jpg", &view);
            for (index, step) in steps.iter().enumerate() {
                let window = view.window.expect("window");
                let action: Action = serde_json::from_str(step).expect("action");
                let started = std::time::Instant::now();
                view = act(&window, &action, &stop, &|_| {}).unwrap_or_else(|fault| panic!("step {}: {}", index + 1, fault.0));
                println!("step {} in {:?}", index + 1, started.elapsed());
                save(&format!("step-{}.jpg", index + 1), &view);
            }
        }
        ["wait", name] => {
            let started = std::time::Instant::now();
            println!("waiting");
            let waited = wait(Some(&target(name)), None, &|| false, &stop, &|_| {}).expect("wait");
            println!("{:?} after {:?}", waited.ended, started.elapsed());
            save("waited.jpg", &waited.view);
        }
        #[cfg(target_os = "linux")]
        ["listen", shortcut, seconds] => {
            println!("the desktop offers combinations: {}", verboo_computer_use::listens());
            let _listening = verboo_computer_use::listen("Verboo Code", shortcut, Box::new(|| println!("pressed")));
            std::thread::sleep(std::time::Duration::from_secs(seconds.parse().expect("seconds")));
        }
        #[cfg(target_os = "linux")]
        ["share", wait @ ..] => {
            println!("shared: {}", verboo_computer_use::request_access());
            let seconds = wait.first().map_or(0, |wait| wait.parse().expect("seconds"));
            std::thread::sleep(std::time::Duration::from_secs(seconds));
        }
        _ => println!("windows | find NAME | open NAME | capture APP | do APP ACTION... | wait APP"),
    }
}

fn main() {
    std::thread::spawn(|| {
        let done = std::panic::catch_unwind(run).is_ok();
        std::process::exit(i32::from(!done));
    });
    // The system calls that belong to the main thread wait for it.
    #[cfg(target_os = "macos")]
    {
        #[link(name = "CoreFoundation", kind = "framework")]
        extern "C" {
            fn CFRunLoopRun();
        }
        unsafe { CFRunLoopRun() };
    }
    std::thread::park();
}
