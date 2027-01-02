mod admin_alerts;
mod auth;
mod business;
mod catalog;
mod commerce;
mod db;
mod identity;
mod inventory;
mod live;
mod market;
mod membership;
mod operations;
mod push;
mod sales;
mod security;
mod shops;
mod snapshot;
mod support;
mod terminal;
mod wallet;
mod website;

use axum::{
    Router,
    extract::{DefaultBodyLimit, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use db::Database;
use std::{
    env,
    net::Ipv4Addr,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{net::TcpListener, signal, sync::Semaphore, time::timeout};

async fn ready(State(db): State<Database>) -> Result<StatusCode, market::Error> {
    if !db.write.available() || !db.read.available() || !db.storefront.available() {
        return Err(market::Error::Busy);
    }
    // A read alone still works when the writer is blocked. Exercise all queues
    // and wait for COMMIT. Limit WAL traffic from public readiness checks.
    let check = async {
        tokio::try_join!(
            db.read.run(|conn| {
                // Re-prepare after a schema change, without scanning customer data.
                conn.prepare_cached(
                    "SELECT s.digest,r.cash,n.qty,l.qty,t.shift_id
                    FROM staff_sessions s, op_receipts r INDEXED BY op_receipt_date,
                    op_net_lines n INDEXED BY op_net_date, pos_lots l INDEXED BY pos_lots_fefo,
                    pos_shifts t, membership_terms m, counter_sales cs, counter_counts cc,
                    counter_moves cm, counter_flow cf, credit_accounts ca, credit_reservations cr,
                    deposits dp, membership_rates mr, retail_products rp, retail_containers rc,
                    supply_events se, supply_debts sd, point_tenders pt, point_returns pr,
                    wallet_authorizations wauth, wallet_passes wpass, wallet_baskets wbask,
                    provider_jobs pjob, provider_links plink, channel_stock cstock,
                    channel_orders cord, channel_events cevt, channel_holds chold LIMIT 0",
                )?
                .exists([])?;
                Ok(())
            }),
            db.storefront.run(|conn| {
                conn.prepare_cached("SELECT 1 FROM orders LIMIT 1")?
                    .exists([])?;
                Ok(())
            }),
            db.write.metric(|conn| {
                conn.execute(
                    "INSERT INTO storage_probe VALUES (1,unixepoch())
                     ON CONFLICT(id) DO UPDATE SET touched=excluded.touched
                     WHERE touched<=excluded.touched-10 OR touched>excluded.touched",
                    [],
                )?;
                Ok(())
            })
        )
    };
    match timeout(Duration::from_millis(1500), check).await {
        Ok(Ok(_)) => Ok(StatusCode::NO_CONTENT),
        _ => Err(market::Error::Busy),
    }
}

#[derive(Default)]
struct Metrics {
    ok: AtomicU64,
    rejected: AtomicU64,
    failed: AtomicU64,
    micros: AtomicU64,
}

impl Metrics {
    fn record(&self, status: StatusCode, start: Instant) {
        let count = if status.is_success() {
            &self.ok
        } else if status.is_server_error() {
            &self.failed
        } else {
            &self.rejected
        };
        count.fetch_add(1, Relaxed);
        self.micros
            .fetch_add(start.elapsed().as_micros() as u64, Relaxed);
    }
    fn render(&self, stats: &db::WorkerStats) -> String {
        format!(
            concat!(
                "# TYPE point_http_requests_total counter\n",
                "point_http_requests_total{{result=\"ok\"}} {}\n",
                "point_http_requests_total{{result=\"rejected\"}} {}\n",
                "point_http_requests_total{{result=\"failed\"}} {}\n",
                "# TYPE point_http_duration_seconds_total counter\n",
                "point_http_duration_seconds_total {}\n",
                "# TYPE point_db_errors_total counter\n",
                "point_db_errors_total{{reason=\"queue\"}} {}\n",
                "point_db_errors_total{{reason=\"panic\"}} {}\n",
                "point_db_errors_total{{reason=\"batch\"}} {}\n",
                "point_db_errors_total{{reason=\"detached\"}} {}\n"
            ),
            self.ok.load(Relaxed),
            self.rejected.load(Relaxed),
            self.failed.load(Relaxed),
            self.micros.load(Relaxed) as f64 / 1_000_000.0,
            stats.rejected.load(Relaxed),
            stats.panics.load(Relaxed),
            stats.failed_batches.load(Relaxed),
            stats.missing_file.load(Relaxed)
        )
    }
}

#[derive(Clone)]
struct Guard {
    authorization: Arc<str>,
    capacity: Arc<Semaphore>,
    storefront: Arc<Semaphore>,
    metrics: Arc<Metrics>,
}

async fn private_api(
    State(guard): State<Guard>,
    req: axum::extract::Request,
    next: Next,
) -> Response {
    let start = Instant::now();
    let authorized = req
        .headers()
        .get(header::AUTHORIZATION)
        .is_some_and(|value| bool::from(value.as_bytes().ct_eq(guard.authorization.as_bytes())));
    if !authorized || req.headers().contains_key(header::ORIGIN) {
        guard.metrics.record(StatusCode::UNAUTHORIZED, start);
        return StatusCode::UNAUTHORIZED.into_response();
    }
    // A burst of anonymous shop traffic cannot consume all POS permits.
    let capacity = if req.uri().path().starts_with("/v1/store")
        || matches!(req.uri().path(), "/v1/place" | "/v1/track" | "/v1/website")
    {
        &guard.storefront
    } else {
        &guard.capacity
    };
    let mut response = if let Ok(_permit) = capacity.try_acquire() {
        timeout(Duration::from_secs(4), next.run(req))
            .await
            .unwrap_or_else(|_| market::Error::Busy.into_response())
    } else {
        market::Error::Busy.into_response()
    };
    if response.status() == StatusCode::SERVICE_UNAVAILABLE {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, header::HeaderValue::from_static("2"));
    }
    guard.metrics.record(response.status(), start);
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

fn app(db: Database, token: &str) -> Router {
    let metrics = Arc::new(Metrics::default());
    let stats = db.stats.clone();
    let guard = Guard {
        authorization: format!("Bearer {token}").into(),
        capacity: Arc::new(Semaphore::new(32)),
        storefront: Arc::new(Semaphore::new(16)),
        metrics: metrics.clone(),
    };
    let pos = commerce::routes()
        .merge(shops::routes())
        .merge(snapshot::routes())
        .merge(inventory::routes())
        .merge(push::routes())
        .merge(admin_alerts::routes())
        .merge(membership::routes())
        .merge(support::routes())
        .merge(sales::routes())
        .merge(operations::routes());
    let mut api = Router::new()
        .merge(wallet::routes())
        .merge(identity::routes())
        .nest(
            "/v1/pos",
            auth::routes(db.clone(), pos).merge(sales::providers::public_routes()),
        )
        .route("/v1/live/wait", post(live::wait))
        .route("/v1/push/claim", post(push::claim))
        .route("/v1/push/finish", post(push::finish))
        .route("/v1/live/versions", post(live::versions))
        .route("/v1/point/event", terminal::events())
        .route("/health", get(ready))
        .route(
            "/metrics",
            get(move || async move { metrics.render(&stats) }),
        )
        .route("/v1/website", get(website::banner).post(website::track))
        .route("/v1/store", post(market::store))
        .route("/v1/store-domain", post(shops::resolve))
        .route("/v1/store-event", post(shops::event))
        .route("/v1/place", post(market::place))
        .route("/v1/track", post(market::track));
    if cfg!(test) || env::var("POINT_WALLET_DEMO").as_deref() == Ok("1") {
        api = api
            .route("/v1/publish", post(market::publish))
            .route("/v1/orders", post(market::orders))
            .route("/v1/order-status", post(market::update));
    }
    api.layer(DefaultBodyLimit::max(256 * 1024))
        .layer(middleware::from_fn_with_state(guard, private_api))
        .with_state(db)
}

async fn shutdown() {
    if env::var("POINT_PARENT_PIPE").as_deref() != Ok("1") {
        return termination_signal().await;
    }
    // The gateway owns the write end. EOF also covers an abrupt parent death
    // without leaving a private API, its writer and its credentials running.
    let (closed, parent_gone) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let _ = std::io::stdin().read(&mut [0_u8]);
        let _ = closed.send(());
    });
    tokio::select! {
        _ = termination_signal() => {},
        _ = parent_gone => {},
    }
}

async fn termination_signal() {
    #[cfg(unix)]
    {
        let mut term =
            signal::unix::signal(signal::unix::SignalKind::terminate()).expect("SIGTERM");
        tokio::select! {
            _ = signal::ctrl_c() => {},
            _ = term.recv() => {},
        }
    }
    #[cfg(not(unix))]
    let _ = signal::ctrl_c().await;
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let existing = match env::var("POINT_REQUIRE_EXISTING") {
        Ok(v) if v == "1" => true,
        Ok(v) if v == "0" => false,
        Err(env::VarError::NotPresent) => env::var("POINT_RELEASE").as_deref() == Ok("1"),
        _ => return Err("Valor no válido de POINT_REQUIRE_EXISTING".into()),
    };
    let path = match env::var_os("POINT_API_DB") {
        Some(path) if !path.is_empty() => path,
        None if !existing && args.is_empty() => "point.sqlite".into(),
        _ => return Err("Configura POINT_API_DB explícitamente".into()),
    };
    match args.as_slice() {
        [cmd] if cmd == "init" => return db::init(Path::new(&path)),
        [cmd] if cmd == "verify" => return db::verify(Path::new(&path)),
        [cmd, target] if cmd == "backup" => return db::backup(Path::new(&path), Path::new(target)),
        [] => {}
        _ => return Err("Uso: point-api [init | verify | backup destino.sqlite]".into()),
    }
    let token = env::var("POINT_API_TOKEN").unwrap_or_default();
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Configura POINT_API_TOKEN con 32 bytes aleatorios en hexadecimal".into());
    }
    let port: u16 = env::var("POINT_API_PORT")
        .unwrap_or_else(|_| "4300".into())
        .parse()?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let db = if existing {
        Database::open_existing(Path::new(&path))?
    } else {
        Database::open(Path::new(&path))?
    };
    println!("Point API · http://{}", listener.local_addr()?);
    axum::serve(listener, app(db, &token))
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod access_tests;

#[cfg(test)]
mod resilience_tests;
