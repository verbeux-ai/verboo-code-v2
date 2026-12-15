use std::{convert::Infallible, net::Ipv4Addr, sync::Arc, time::Duration};

use http_body_util::Full;
use hyper::{
    body::{Bytes, Incoming},
    header::{CACHE_CONTROL, CONTENT_TYPE, HOST, X_CONTENT_TYPE_OPTIONS},
    server::conn::http1,
    service::service_fn,
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use tokio::{
    net::TcpListener,
    sync::{OnceCell, Semaphore},
    time::timeout,
};
use url::Url;

pub(crate) const SHELL_PATH: &str = "/support-chat.html";
const SCRIPT_PATH: &str = "/support-chat.js";
const UNAVAILABLE: &str = "support_chat_unavailable";

/// A private loopback origin for the bundled support assets. The workspace
/// permits HTTP ancestors for its widget, including for packaged WebViews.
#[derive(Default)]
pub(crate) struct SupportShell(OnceCell<Url>);

impl SupportShell {
    pub(crate) async fn origin(&self) -> Result<Url, &'static str> {
        self.0.get_or_try_init(start).await.cloned()
    }
}

async fn start() -> Result<Url, &'static str> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|_| UNAVAILABLE)?;
    let host = listener.local_addr().map_err(|_| UNAVAILABLE)?.to_string();
    let origin = Url::parse(&format!("http://{host}")).map_err(|_| UNAVAILABLE)?;
    let host: Arc<str> = Arc::from(host);
    tokio::spawn(async move {
        let connections = Arc::new(Semaphore::new(16));
        while let Ok((socket, _)) = listener.accept().await {
            let Ok(permit) = connections.clone().try_acquire_owned() else {
                continue;
            };
            let host = host.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let serve = service_fn(move |request| {
                    std::future::ready(Ok::<_, Infallible>(asset(&host, request)))
                });
                let connection = http1::Builder::new()
                    .keep_alive(false)
                    .serve_connection(TokioIo::new(socket), serve);
                let _ = timeout(Duration::from_secs(5), connection).await;
            });
        }
    });
    Ok(origin)
}

fn asset(host: &str, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let valid_request = request
        .headers()
        .get(HOST)
        .is_some_and(|value| value == host)
        && matches!(*request.method(), Method::GET | Method::HEAD)
        && request.uri().query().is_none();
    let (content_type, body) = match request.uri().path() {
        SHELL_PATH if valid_request => (
            "text/html; charset=utf-8",
            include_str!("../../tauri/ui/support-chat.html"),
        ),
        SCRIPT_PATH if valid_request => (
            "text/javascript; charset=utf-8",
            include_str!("../../tauri/ui/support-chat.js"),
        ),
        _ => {
            return Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Full::default())
                .expect("fixed missing response")
        }
    };
    let data = if request.method() == Method::HEAD {
        Bytes::new()
    } else {
        Bytes::from_static(body.as_bytes())
    };
    Response::builder()
        .header(CONTENT_TYPE, content_type)
        .header(CACHE_CONTROL, "no-store")
        .header(X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Full::new(data))
        .expect("fixed support asset response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn serves_only_support_assets_on_the_dedicated_loopback_origin() {
        let shell = SupportShell::default();
        let origin = shell.origin().await.unwrap();
        assert_eq!(origin.host_str(), Some("127.0.0.1"));
        assert_eq!(shell.origin().await.unwrap(), origin);

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let page = client
            .get(origin.join(SHELL_PATH).unwrap())
            .send()
            .await
            .unwrap();
        assert_eq!(page.status(), StatusCode::OK);
        assert!(page.text().await.unwrap().contains("./support-chat.js"));
        let script = client
            .get(origin.join(SCRIPT_PATH).unwrap())
            .send()
            .await
            .unwrap();
        assert_eq!(script.status(), StatusCode::OK);
        assert!(script
            .text()
            .await
            .unwrap()
            .contains("startVerbooSupportChat"));
        for path in ["/", "/index.html", "/support-chat.html?token=fixture"] {
            assert_eq!(
                client
                    .get(origin.join(path).unwrap())
                    .send()
                    .await
                    .unwrap()
                    .status(),
                StatusCode::NOT_FOUND
            );
        }
        assert_eq!(
            client
                .get(origin.join(SHELL_PATH).unwrap())
                .header(HOST, "example.test")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
    }
}
