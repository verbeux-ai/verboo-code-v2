//! Drives one application from a terminal: `live windows`, `live find NAME`, `live open NAME`, `live do APP ACTION...`.
//! Actions are the JSON the Host sends. They move the pointer and type in the named application.
use verboo_computer_use::{act, access, capture, find_app, open_app, windows, Action, View};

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
            let list = windows().expect("windows");
            let item = list.iter().find(|item| item.window.app == *name).expect("window");
            save("capture.jpg", &capture(&item.window, &stop).expect("capture"));
        }
        ["do", name, steps @ ..] => {
            let list = windows().expect("windows");
            let item = list.iter().find(|item| item.window.app == *name).expect("window");
            let mut view = capture(&item.window, &stop).expect("capture");
            save("step-0.jpg", &view);
            for (index, step) in steps.iter().enumerate() {
                let window = view.window.expect("window");
                let action: Action = serde_json::from_str(step).expect("action");
                let started = std::time::Instant::now();
                view = act(&window, &action, &stop).unwrap_or_else(|fault| panic!("step {}: {}", index + 1, fault.0));
                println!("step {} in {:?}", index + 1, started.elapsed());
                save(&format!("step-{}.jpg", index + 1), &view);
            }
        }
        _ => println!("windows | find NAME | open NAME | capture APP | do APP ACTION..."),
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
