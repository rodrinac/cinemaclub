pub mod pitch;
pub mod proxy;
pub mod share;

#[cfg(any(target_arch = "wasm32", test))]
mod pitch_route {
    use std::collections::BTreeMap;

    use serde_json::{json, Value};
    use url::Url;

    use crate::pitch::{self, AiPitchRequest, PitchApiBody, DEFAULT_PITCH_MODEL};
    use crate::proxy::{
        self, Endpoint, LimiterProbe, MissingBindingPolicy, RateLimitDecision, RateLimitSpec,
        Reply, DEFAULT_SHARE_LANGUAGE, PITCH_RATE_LIMITER_BINDING,
        PITCH_RATE_LIMITER_PERIOD_SECONDS, RATE_LIMITER_BINDING, RATE_LIMITER_PERIOD_SECONDS,
        SUCCESS_CACHE_CONTROL,
    };

    pub(crate) trait PitchBackend {
        fn has_ai(&self) -> bool;
        fn now_ms(&self) -> f64;
        fn tmdb_token(&self) -> Option<String>;
        fn pitch_model(&self) -> Option<String>;
        fn cache_get(&mut self, key: &str, now_ms: f64) -> Option<String>;
        fn cache_set(&mut self, key: String, value: String, now_ms: f64);
        async fn probe_rate_limiter(&mut self, binding: &str) -> LimiterProbe;
        async fn fetch_tmdb(
            &mut self,
            url: &Url,
            token: &str,
        ) -> std::result::Result<(u16, String), String>;
        async fn run_ai(
            &mut self,
            model: &str,
            request: &AiPitchRequest,
        ) -> std::result::Result<Value, String>;
        fn log_info(&mut self, payload: Value);
        fn log_error(&mut self, payload: Value);
    }

    pub(crate) async fn execute_pitch_request(
        backend: &mut impl PitchBackend,
        movie_id: u64,
        canonical_path: &str,
        safe_params: &BTreeMap<String, String>,
        cors_headers: Vec<(&'static str, String)>,
        req_id: &str,
    ) -> Reply {
        if !backend.has_ai() {
            return Reply::error(503, "Movie pitches are unavailable.", cors_headers);
        }

        let cache_key = proxy::build_cache_key(canonical_path, safe_params);
        let now = backend.now_ms();

        if let Some(cached_body) = backend.cache_get(&cache_key, now) {
            backend.log_info(json!({
                "kind": "movie_pitch_request",
                "requestId": req_id,
                "route": "/api/movies/:id/pitch",
                "status": 200,
                "cache": "hit",
            }));
            let mut headers = cors_headers;
            headers.push(("Cache-Control", SUCCESS_CACHE_CONTROL.to_string()));
            return Reply::raw_json(200, cached_body, headers);
        }

        // Ordinary API rate limiting fails open when RATE_LIMITER is unbound,
        // while PITCH_RATE_LIMITER below fails closed to protect Workers AI budget.
        let api_limit_spec = RateLimitSpec {
            binding: RATE_LIMITER_BINDING,
            period_seconds: RATE_LIMITER_PERIOD_SECONDS,
            missing_binding_policy: MissingBindingPolicy::FailOpen,
            unavailable_message: "Movie pitches are unavailable.",
            log_kind: "movie_pitch_error",
            route: "/api/movies/:id/pitch",
            request_id: req_id,
        };
        let api_probe = backend.probe_rate_limiter(RATE_LIMITER_BINDING).await;
        match proxy::evaluate_rate_limit(api_probe, &api_limit_spec, &cors_headers) {
            RateLimitDecision::Allow {
                missing_binding_log,
            } => {
                if let Some(log) = missing_binding_log {
                    backend.log_error(log);
                }
            }
            RateLimitDecision::Reject { reply, error_log } => {
                if let Some(log) = error_log {
                    backend.log_error(log);
                }
                return reply;
            }
        }

        let pitch_limit_spec = RateLimitSpec {
            binding: PITCH_RATE_LIMITER_BINDING,
            period_seconds: PITCH_RATE_LIMITER_PERIOD_SECONDS,
            missing_binding_policy: MissingBindingPolicy::FailClosed,
            unavailable_message: "Movie pitches are unavailable.",
            log_kind: "movie_pitch_error",
            route: "/api/movies/:id/pitch",
            request_id: req_id,
        };
        let pitch_probe = backend.probe_rate_limiter(PITCH_RATE_LIMITER_BINDING).await;
        match proxy::evaluate_rate_limit(pitch_probe, &pitch_limit_spec, &cors_headers) {
            RateLimitDecision::Allow {
                missing_binding_log,
            } => {
                if let Some(log) = missing_binding_log {
                    backend.log_error(log);
                }
            }
            RateLimitDecision::Reject { reply, error_log } => {
                if let Some(log) = error_log {
                    backend.log_error(log);
                }
                return reply;
            }
        }

        let Some(token) = backend.tmdb_token() else {
            return Reply::error(502, "Unable to reach the movie service.", cors_headers);
        };

        let upstream_params =
            proxy::build_upstream_params(Endpoint::Pitch, safe_params, now as i64);
        let Ok(upstream_url) =
            proxy::build_tmdb_url(Endpoint::Pitch, Some(movie_id), &upstream_params)
        else {
            return Reply::error(502, "Unable to reach the movie service.", cors_headers);
        };

        let movie: Value = match backend.fetch_tmdb(&upstream_url, &token).await {
            Ok((404, _)) => return Reply::error(404, "Movie not found.", cors_headers),
            Ok((status, text)) if (200..300).contains(&status) => {
                match serde_json::from_str(&text) {
                    Ok(val) => val,
                    Err(err) => {
                        backend.log_error(json!({
                            "kind": "movie_pitch_error",
                            "requestId": req_id,
                            "route": "/api/movies/:id/pitch",
                            "reason": "upstream_failure",
                            "message": err.to_string(),
                        }));
                        return Reply::error(
                            502,
                            "Unable to reach the movie service.",
                            cors_headers,
                        );
                    }
                }
            }
            Ok((status, _)) => {
                backend.log_error(json!({
                    "kind": "movie_pitch_error",
                    "requestId": req_id,
                    "route": "/api/movies/:id/pitch",
                    "reason": "upstream_failure",
                    "message": format!("TMDB responded with status {status}"),
                }));
                return Reply::error(502, "Unable to reach the movie service.", cors_headers);
            }
            Err(message) => {
                backend.log_error(json!({
                    "kind": "movie_pitch_error",
                    "requestId": req_id,
                    "route": "/api/movies/:id/pitch",
                    "reason": "upstream_failure",
                    "message": message,
                }));
                return Reply::error(502, "Unable to reach the movie service.", cors_headers);
            }
        };

        let language = safe_params
            .get("language")
            .map(String::as_str)
            .unwrap_or(DEFAULT_SHARE_LANGUAGE);
        let model = backend
            .pitch_model()
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty())
            .unwrap_or_else(|| DEFAULT_PITCH_MODEL.to_string());

        let ai_request = pitch::build_ai_request(&movie, language);
        let started_at = backend.now_ms();
        let envelope: Value = match backend.run_ai(&model, &ai_request).await {
            Ok(val) => val,
            Err(err) => {
                backend.log_error(json!({
                    "kind": "movie_pitch_error",
                    "requestId": req_id,
                    "route": "/api/movies/:id/pitch",
                    "reason": "generation_failure",
                    "message": err,
                }));
                return Reply::error(502, "Unable to generate a pitch right now.", cors_headers);
            }
        };

        let generated = match pitch::parse_workers_ai_envelope(&envelope) {
            Ok(res) => res,
            Err(message) => {
                backend.log_error(json!({
                    "kind": "movie_pitch_error",
                    "requestId": req_id,
                    "route": "/api/movies/:id/pitch",
                    "reason": "generation_failure",
                    "message": message,
                }));
                return Reply::error(502, "Unable to generate a pitch right now.", cors_headers);
            }
        };

        let payload = PitchApiBody {
            id: movie_id,
            pitch: generated.pitch,
            moods: generated.moods,
        };
        let body = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
        backend.cache_set(cache_key, body.clone(), backend.now_ms());

        backend.log_info(json!({
            "kind": "movie_pitch_request",
            "requestId": req_id,
            "route": "/api/movies/:id/pitch",
            "status": 200,
            "cache": "miss",
            "generationLatencyMs": (backend.now_ms() - started_at) as i64,
        }));

        let mut headers = cors_headers;
        headers.push(("Cache-Control", SUCCESS_CACHE_CONTROL.to_string()));
        Reply::raw_json(200, body, headers)
    }
}

#[cfg(target_arch = "wasm32")]
mod runtime {
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    use serde_json::{json, Value};
    use url::Url;
    use worker::{
        console_error, console_log, event, js_sys, Context, Env, Fetch, Headers, Method, Request,
        RequestInit, RequestRedirect, Response, Result,
    };

    use crate::pitch::AiPitchRequest;
    use crate::pitch_route::{self, PitchBackend};
    use crate::proxy::{
        self, Endpoint, LimiterProbe, MissingBindingPolicy, Policy, RateLimitDecision,
        RateLimitSpec, Reply, ResponseCache, RouteMatch, DEFAULT_CACHE_MAX_ENTRIES,
        DEFAULT_CACHE_TTL_MS, DEFAULT_SHARE_LANGUAGE, PITCH_CACHE_TTL_MS, RATE_LIMITER_BINDING,
        RATE_LIMITER_PERIOD_SECONDS, SECURITY_HEADERS, SUCCESS_CACHE_CONTROL,
    };
    use crate::share;

    #[derive(Clone)]
    struct CachedTmdb {
        status: u16,
        body: String,
    }

    thread_local! {
        static TMDB_CACHE: RefCell<ResponseCache<CachedTmdb>> =
            RefCell::new(ResponseCache::new(DEFAULT_CACHE_TTL_MS, DEFAULT_CACHE_MAX_ENTRIES));
        static SHARE_CACHE: RefCell<ResponseCache<String>> =
            RefCell::new(ResponseCache::new(DEFAULT_CACHE_TTL_MS, DEFAULT_CACHE_MAX_ENTRIES));
        static PITCH_CACHE: RefCell<ResponseCache<String>> =
            RefCell::new(ResponseCache::new(PITCH_CACHE_TTL_MS, DEFAULT_CACHE_MAX_ENTRIES));
    }

    fn now_ms() -> f64 {
        js_sys::Date::now()
    }

    fn env_var(env: &Env, name: &str) -> Option<String> {
        env.var(name).ok().map(|v| v.to_string())
    }

    fn tmdb_token(env: &Env) -> Option<String> {
        env.secret("TMDB_API_TOKEN")
            .ok()
            .or_else(|| env.var("TMDB_API_TOKEN").ok())
            .map(|v| v.to_string().trim().to_string())
            .filter(|v| !v.is_empty())
    }

    fn client_ip(request: &Request) -> Option<String> {
        request
            .headers()
            .get("cf-connecting-ip")
            .ok()
            .flatten()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    fn request_id(request: &Request) -> String {
        request
            .headers()
            .get("cf-ray")
            .ok()
            .flatten()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| format!("worker-{}", now_ms() as i64))
    }

    /// Probe a Cloudflare Rate Limiting binding. When configured, fail closed if
    /// client identity is missing or the limiter errors.
    async fn probe_env_rate_limiter(env: &Env, request: &Request, binding: &str) -> LimiterProbe {
        let Ok(limiter) = env.rate_limiter(binding) else {
            return LimiterProbe::BindingMissing;
        };
        let Some(key) = client_ip(request) else {
            return LimiterProbe::Denied;
        };
        if limiter
            .limit(key)
            .await
            .is_ok_and(|outcome| outcome.success)
        {
            LimiterProbe::Allowed
        } else {
            LimiterProbe::Denied
        }
    }

    async fn check_rate_limit(
        env: &Env,
        request: &Request,
        spec: &RateLimitSpec<'_>,
        cors_headers: &[(&'static str, String)],
    ) -> std::result::Result<(), Reply> {
        let probe = probe_env_rate_limiter(env, request, spec.binding).await;
        match proxy::evaluate_rate_limit(probe, spec, cors_headers) {
            RateLimitDecision::Allow {
                missing_binding_log,
            } => {
                if let Some(log) = missing_binding_log {
                    log_error(log);
                }
                Ok(())
            }
            RateLimitDecision::Reject { reply, error_log } => {
                if let Some(log) = error_log {
                    log_error(log);
                }
                Err(reply)
            }
        }
    }

    fn to_worker_response(reply: Reply) -> Result<Response> {
        let mut response = if reply.body.is_empty() {
            Response::empty()?
        } else {
            Response::ok(reply.body)?
        }
        .with_status(reply.status);

        for (name, value) in reply.headers {
            response.headers_mut().set(name, &value)?;
        }
        for &(name, value) in SECURITY_HEADERS {
            response.headers_mut().set(name, value)?;
        }
        Ok(response)
    }

    fn html_reply(status: u16, body: String, extra_headers: Vec<(&'static str, String)>) -> Reply {
        Reply::html(status, body, extra_headers)
    }

    async fn fetch_tmdb(url: &Url, token: &str) -> std::result::Result<(u16, String), String> {
        let headers = Headers::new();
        headers
            .set("Accept", "application/json")
            .map_err(|e| e.to_string())?;
        headers
            .set("Authorization", &format!("Bearer {token}"))
            .map_err(|e| e.to_string())?;

        // workerd does not implement `redirect: "error"` (throws TypeError).
        // Use `manual` and explicitly reject 3xx responses so redirects are never followed.
        let mut init = RequestInit::new();
        init.with_method(Method::Get)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual);

        let outbound = Request::new_with_init(url.as_str(), &init).map_err(|e| e.to_string())?;
        let mut response = Fetch::Request(outbound)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = response.status_code();
        if (300..400).contains(&status) {
            return Err(format!("Refusing upstream redirect ({status})"));
        }
        let text = response.text().await.map_err(|e| e.to_string())?;
        Ok((status, text))
    }

    fn log_info(payload: Value) {
        console_log!("{}", payload);
    }

    fn log_error(payload: Value) {
        console_error!("{}", payload);
    }

    struct ReqCtx<'a> {
        env: &'a Env,
        request: &'a Request,
        req_id: &'a str,
    }

    async fn handle_tmdb_request(
        ctx: &ReqCtx<'_>,
        endpoint: Endpoint,
        movie_id: Option<u64>,
        canonical_path: &str,
        safe_params: &BTreeMap<String, String>,
        cors_headers: Vec<(&'static str, String)>,
    ) -> Reply {
        let ReqCtx {
            env,
            request,
            req_id,
        } = *ctx;
        let cache_key = proxy::build_cache_key(canonical_path, safe_params);
        let now = now_ms();

        if let Some(cached) = TMDB_CACHE.with_borrow_mut(|c| c.get(&cache_key, now)) {
            log_info(json!({
                "kind": "tmdb_proxy_request",
                "source": "worker",
                "requestId": req_id,
                "route": canonical_path,
                "method": "GET",
                "status": cached.status,
                "cache": "hit",
            }));
            let mut headers = cors_headers;
            headers.push(("Cache-Control", SUCCESS_CACHE_CONTROL.to_string()));
            return Reply::raw_json(cached.status, cached.body, headers);
        }

        // Ordinary TMDB reads deliberately fail open when RATE_LIMITER is missing.
        let rate_limit_spec = RateLimitSpec {
            binding: RATE_LIMITER_BINDING,
            period_seconds: RATE_LIMITER_PERIOD_SECONDS,
            missing_binding_policy: MissingBindingPolicy::FailOpen,
            unavailable_message: "Movie service is unavailable.",
            log_kind: "tmdb_proxy_error",
            route: canonical_path,
            request_id: req_id,
        };
        if let Err(reply) = check_rate_limit(env, request, &rate_limit_spec, &cors_headers).await {
            return reply;
        }

        let Some(token) = tmdb_token(env) else {
            log_error(json!({
                "kind": "tmdb_proxy_error",
                "requestId": req_id,
                "route": canonical_path,
                "reason": "token_unavailable",
                "message": "TMDB_API_TOKEN Worker secret is not configured.",
            }));
            return Reply::error(502, "Unable to reach the movie service.", cors_headers);
        };

        let upstream_params = proxy::build_upstream_params(endpoint, safe_params, now as i64);
        let Ok(upstream_url) = proxy::build_tmdb_url(endpoint, movie_id, &upstream_params) else {
            return Reply::error(502, "Unable to reach the movie service.", cors_headers);
        };

        let started_at = now_ms();
        match fetch_tmdb(&upstream_url, &token).await {
            Ok((status, text)) => {
                let parsed: Value = if text.is_empty() {
                    json!({})
                } else {
                    match serde_json::from_str(&text) {
                        Ok(val) => val,
                        Err(err) => {
                            log_error(json!({
                                "kind": "tmdb_proxy_error",
                                "requestId": req_id,
                                "route": canonical_path,
                                "reason": "upstream_failure",
                                "message": err.to_string(),
                            }));
                            return Reply::error(
                                502,
                                "Unable to reach the movie service.",
                                cors_headers,
                            );
                        }
                    }
                };
                let body = serde_json::to_string(&parsed).unwrap_or_else(|_| "{}".to_string());
                let is_success = (200..300).contains(&status);

                if is_success {
                    TMDB_CACHE.with_borrow_mut(|c| {
                        c.set(
                            cache_key,
                            CachedTmdb {
                                status,
                                body: body.clone(),
                            },
                            now_ms(),
                        );
                    });
                }

                log_info(json!({
                    "kind": "tmdb_proxy_request",
                    "source": "worker",
                    "requestId": req_id,
                    "route": canonical_path,
                    "method": "GET",
                    "status": status,
                    "upstreamStatus": status,
                    "cache": "miss",
                    "upstreamLatencyMs": (now_ms() - started_at) as i64,
                }));

                let mut headers = cors_headers;
                if is_success {
                    headers.push(("Cache-Control", SUCCESS_CACHE_CONTROL.to_string()));
                }
                Reply::raw_json(status, body, headers)
            }
            Err(message) => {
                log_error(json!({
                    "kind": "tmdb_proxy_error",
                    "requestId": req_id,
                    "route": canonical_path,
                    "reason": "upstream_failure",
                    "message": message,
                }));
                Reply::error(502, "Unable to reach the movie service.", cors_headers)
            }
        }
    }

    struct WorkerPitchBackend<'a> {
        env: &'a Env,
        request: &'a Request,
    }

    impl PitchBackend for WorkerPitchBackend<'_> {
        fn has_ai(&self) -> bool {
            self.env.ai("AI").is_ok()
        }

        fn now_ms(&self) -> f64 {
            now_ms()
        }

        fn tmdb_token(&self) -> Option<String> {
            tmdb_token(self.env)
        }

        fn pitch_model(&self) -> Option<String> {
            env_var(self.env, "PITCH_MODEL")
        }

        fn cache_get(&mut self, key: &str, now: f64) -> Option<String> {
            PITCH_CACHE.with_borrow_mut(|c| c.get(key, now))
        }

        fn cache_set(&mut self, key: String, value: String, now: f64) {
            PITCH_CACHE.with_borrow_mut(|c| c.set(key, value, now));
        }

        async fn probe_rate_limiter(&mut self, binding: &str) -> LimiterProbe {
            probe_env_rate_limiter(self.env, self.request, binding).await
        }

        async fn fetch_tmdb(
            &mut self,
            url: &Url,
            token: &str,
        ) -> std::result::Result<(u16, String), String> {
            fetch_tmdb(url, token).await
        }

        async fn run_ai(
            &mut self,
            model: &str,
            request: &AiPitchRequest,
        ) -> std::result::Result<Value, String> {
            let ai = self.env.ai("AI").map_err(|e| e.to_string())?;
            ai.run(model, request).await.map_err(|e| e.to_string())
        }

        fn log_info(&mut self, payload: Value) {
            log_info(payload);
        }

        fn log_error(&mut self, payload: Value) {
            log_error(payload);
        }
    }

    async fn handle_pitch_request(
        env: &Env,
        request: &Request,
        movie_id: u64,
        canonical_path: &str,
        safe_params: &BTreeMap<String, String>,
        cors_headers: Vec<(&'static str, String)>,
        req_id: &str,
    ) -> Reply {
        let mut backend = WorkerPitchBackend { env, request };
        pitch_route::execute_pitch_request(
            &mut backend,
            movie_id,
            canonical_path,
            safe_params,
            cors_headers,
            req_id,
        )
        .await
    }

    async fn handle_share_request(
        env: &Env,
        request: &Request,
        movie_id: u64,
        canonical_path: &str,
        safe_params: &BTreeMap<String, String>,
        share_app_origin: Option<&str>,
        req_id: &str,
    ) -> Reply {
        let Some(app_origin) = share_app_origin else {
            return Reply::error(503, "Share pages are unavailable.", Vec::new());
        };

        let language = safe_params
            .get("lang")
            .map(String::as_str)
            .unwrap_or(DEFAULT_SHARE_LANGUAGE);
        let cache_key = proxy::build_cache_key(canonical_path, safe_params);
        let now = now_ms();

        if let Some(cached_html) = SHARE_CACHE.with_borrow_mut(|c| c.get(&cache_key, now)) {
            log_info(json!({
                "kind": "movie_share_request",
                "requestId": req_id,
                "route": "/share/movie/:id",
                "status": 200,
                "cache": "hit",
            }));
            return html_reply(
                200,
                cached_html,
                vec![("Cache-Control", SUCCESS_CACHE_CONTROL.to_string())],
            );
        }

        // Share preview pages deliberately fail open when RATE_LIMITER is missing.
        let rate_limit_spec = RateLimitSpec {
            binding: RATE_LIMITER_BINDING,
            period_seconds: RATE_LIMITER_PERIOD_SECONDS,
            missing_binding_policy: MissingBindingPolicy::FailOpen,
            unavailable_message: "Share pages are unavailable.",
            log_kind: "movie_share_error",
            route: "/share/movie/:id",
            request_id: req_id,
        };
        if let Err(reply) = check_rate_limit(env, request, &rate_limit_spec, &[]).await {
            return reply;
        }

        let fallback = |status: u16, redirect_path: &str| {
            html_reply(
                status,
                share::build_fallback_share_page(redirect_path, language, app_origin),
                Vec::new(),
            )
        };

        let Some(token) = tmdb_token(env) else {
            return fallback(502, &format!("/movie/{movie_id}"));
        };

        let upstream_params =
            proxy::build_upstream_params(Endpoint::Share, safe_params, now as i64);
        let Ok(upstream_url) =
            proxy::build_tmdb_url(Endpoint::Share, Some(movie_id), &upstream_params)
        else {
            return fallback(502, &format!("/movie/{movie_id}"));
        };

        let movie: Value = match fetch_tmdb(&upstream_url, &token).await {
            Ok((404, _)) => {
                log_info(json!({
                    "kind": "movie_share_request",
                    "requestId": req_id,
                    "route": "/share/movie/:id",
                    "status": 404,
                    "upstreamStatus": 404,
                    "cache": "miss",
                }));
                return fallback(404, "/");
            }
            Ok((status, text)) if (200..300).contains(&status) => {
                match serde_json::from_str(&text) {
                    Ok(val) => val,
                    Err(err) => {
                        log_error(json!({
                            "kind": "movie_share_error",
                            "requestId": req_id,
                            "route": "/share/movie/:id",
                            "reason": "upstream_failure",
                            "message": err.to_string(),
                        }));
                        return fallback(502, &format!("/movie/{movie_id}"));
                    }
                }
            }
            Ok((status, _)) => {
                log_error(json!({
                    "kind": "movie_share_error",
                    "requestId": req_id,
                    "route": "/share/movie/:id",
                    "reason": "upstream_failure",
                    "message": format!("TMDB responded with status {status}"),
                }));
                return fallback(502, &format!("/movie/{movie_id}"));
            }
            Err(message) => {
                log_error(json!({
                    "kind": "movie_share_error",
                    "requestId": req_id,
                    "route": "/share/movie/:id",
                    "reason": "upstream_failure",
                    "message": message,
                }));
                return fallback(502, &format!("/movie/{movie_id}"));
            }
        };

        let html = share::build_movie_share_page(&movie, movie_id, language, app_origin);
        SHARE_CACHE.with_borrow_mut(|c| c.set(cache_key, html.clone(), now_ms()));
        log_info(json!({
            "kind": "movie_share_request",
            "requestId": req_id,
            "route": "/share/movie/:id",
            "status": 200,
            "cache": "miss",
        }));
        html_reply(
            200,
            html,
            vec![("Cache-Control", SUCCESS_CACHE_CONTROL.to_string())],
        )
    }

    #[event(fetch)]
    async fn fetch(request: Request, env: Env, _ctx: Context) -> Result<Response> {
        let cors_raw = env_var(&env, "CORS_ALLOW_ORIGIN");
        let share_raw = env_var(&env, "SHARE_APP_ORIGIN");

        let cors_allow_origin = match proxy::parse_cors_allow_origin(cors_raw.as_deref()) {
            Ok(origin) => origin,
            Err(message) => {
                log_error(json!({
                    "kind": "tmdb_proxy_error",
                    "reason": "invalid_configuration",
                    "message": message,
                }));
                return to_worker_response(Reply::error(500, "Internal server error.", Vec::new()));
            }
        };

        let share_app_origin = match share::resolve_share_app_origin(
            share_raw.as_deref(),
            cors_allow_origin.as_deref(),
        ) {
            Ok(origin) => origin,
            Err(message) => {
                log_error(json!({
                    "kind": "tmdb_proxy_error",
                    "reason": "invalid_configuration",
                    "message": message,
                }));
                return to_worker_response(Reply::error(500, "Internal server error.", Vec::new()));
            }
        };

        let url_string = request.inner().url();
        let Ok(url) = Url::parse(&url_string) else {
            return to_worker_response(Reply::error(400, "Invalid request URL.", Vec::new()));
        };
        let raw_pathname = proxy::raw_pathname_from_url(&url_string);
        let route_match = proxy::match_route(url.path());
        let cors_headers = if route_match.supported_path() {
            proxy::build_cors_headers(cors_allow_origin.as_deref(), false)
        } else {
            Vec::new()
        };

        if proxy::has_unsafe_path_traversal(raw_pathname) {
            return to_worker_response(Reply::error(400, "Invalid path format.", cors_headers));
        }

        let method = request.method();
        if method == Method::Options {
            if cors_allow_origin.is_some() && route_match.supported_path() {
                let preflight_headers =
                    proxy::build_cors_headers(cors_allow_origin.as_deref(), true);
                return to_worker_response(Reply::empty(204, preflight_headers));
            }
            if route_match.supported_path() {
                return to_worker_response(Reply::error(
                    405,
                    "Only GET requests are supported.",
                    cors_headers,
                ));
            }
            return to_worker_response(Reply::error(404, "Route not found.", Vec::new()));
        }

        if method != Method::Get {
            if route_match.supported_path() {
                return to_worker_response(Reply::error(
                    405,
                    "Only GET requests are supported.",
                    cors_headers,
                ));
            }
            return to_worker_response(Reply::error(404, "Route not found.", Vec::new()));
        }

        let req_id = request_id(&request);
        let req_ctx = ReqCtx {
            env: &env,
            request: &request,
            req_id: &req_id,
        };

        let reply = match route_match {
            RouteMatch::Unknown => Reply::error(404, "Route not found.", Vec::new()),
            RouteMatch::Health => Reply::health(cors_headers),
            RouteMatch::InvalidMovieId => Reply::error(400, "Invalid movie ID.", cors_headers),
            RouteMatch::Share {
                movie_id,
                canonical_path,
            } => match proxy::validate_query_params(&url, Policy::Share) {
                Ok(safe_params) => {
                    handle_share_request(
                        &env,
                        &request,
                        movie_id,
                        &canonical_path,
                        &safe_params,
                        share_app_origin.as_deref(),
                        &req_id,
                    )
                    .await
                }
                Err(message) => Reply::error(400, &message, cors_headers),
            },
            RouteMatch::Pitch {
                movie_id,
                canonical_path,
            } => match proxy::validate_query_params(&url, Policy::Common) {
                Ok(safe_params) => {
                    handle_pitch_request(
                        &env,
                        &request,
                        movie_id,
                        &canonical_path,
                        &safe_params,
                        cors_headers,
                        &req_id,
                    )
                    .await
                }
                Err(message) => Reply::error(400, &message, cors_headers),
            },
            RouteMatch::Tmdb {
                endpoint,
                movie_id,
                canonical_path,
            } => match proxy::validate_query_params(&url, endpoint.policy()) {
                Ok(safe_params) => {
                    handle_tmdb_request(
                        &req_ctx,
                        endpoint,
                        movie_id,
                        &canonical_path,
                        &safe_params,
                        cors_headers,
                    )
                    .await
                }
                Err(message) => Reply::error(400, &message, cors_headers),
            },
        };

        to_worker_response(reply)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashMap};
    use std::future::Future;
    use std::pin::pin;
    use std::task::{Context, Poll, Waker};

    use serde_json::{json, Value};
    use url::Url;

    use crate::pitch::AiPitchRequest;
    use crate::pitch_route::{execute_pitch_request, PitchBackend};
    use crate::proxy::{
        build_cors_headers, LimiterProbe, PITCH_RATE_LIMITER_BINDING, RATE_LIMITER_BINDING,
        RATE_LIMITER_UNAVAILABLE_REASON,
    };

    const FAKE_TMDB_TOKEN: &str = "eyJ-test-secret-token";

    fn block_on_ready<F: Future>(future: F) -> F::Output {
        let mut pinned = pin!(future);
        let waker = Waker::noop();
        let mut cx = Context::from_waker(waker);
        match pinned.as_mut().poll(&mut cx) {
            Poll::Ready(output) => output,
            Poll::Pending => panic!("mock future unexpectedly returned Poll::Pending"),
        }
    }

    struct MockPitchBackend {
        probes: HashMap<String, LimiterProbe>,
        probed_bindings: Vec<String>,
        tmdb_calls: usize,
        ai_calls: usize,
        info_logs: Vec<Value>,
        error_logs: Vec<Value>,
        cache: HashMap<String, String>,
    }

    impl MockPitchBackend {
        fn new(api_probe: LimiterProbe, pitch_probe: LimiterProbe) -> Self {
            let mut probes = HashMap::new();
            probes.insert(RATE_LIMITER_BINDING.to_string(), api_probe);
            probes.insert(PITCH_RATE_LIMITER_BINDING.to_string(), pitch_probe);
            Self {
                probes,
                probed_bindings: Vec::new(),
                tmdb_calls: 0,
                ai_calls: 0,
                info_logs: Vec::new(),
                error_logs: Vec::new(),
                cache: HashMap::new(),
            }
        }
    }

    impl PitchBackend for MockPitchBackend {
        fn has_ai(&self) -> bool {
            true
        }

        fn now_ms(&self) -> f64 {
            1_000.0
        }

        fn tmdb_token(&self) -> Option<String> {
            Some(FAKE_TMDB_TOKEN.to_string())
        }

        fn pitch_model(&self) -> Option<String> {
            None
        }

        fn cache_get(&mut self, key: &str, _now_ms: f64) -> Option<String> {
            self.cache.get(key).cloned()
        }

        fn cache_set(&mut self, key: String, value: String, _now_ms: f64) {
            self.cache.insert(key, value);
        }

        async fn probe_rate_limiter(&mut self, binding: &str) -> LimiterProbe {
            self.probed_bindings.push(binding.to_string());
            self.probes
                .get(binding)
                .copied()
                .unwrap_or(LimiterProbe::BindingMissing)
        }

        async fn fetch_tmdb(
            &mut self,
            _url: &Url,
            _token: &str,
        ) -> std::result::Result<(u16, String), String> {
            self.tmdb_calls += 1;
            Ok((
                200,
                json!({
                    "id": 687163,
                    "title": "Project Hail Mary",
                    "release_date": "2026-03-15",
                    "genres": [{ "id": 878, "name": "Science Fiction" }],
                    "runtime": 156
                })
                .to_string(),
            ))
        }

        async fn run_ai(
            &mut self,
            _model: &str,
            _request: &AiPitchRequest,
        ) -> std::result::Result<Value, String> {
            self.ai_calls += 1;
            Ok(json!({
                "response": {
                    "pitch": "A sharp sci-fi survival story.",
                    "moods": ["tense", "hopeful"]
                }
            }))
        }

        fn log_info(&mut self, payload: Value) {
            self.info_logs.push(payload);
        }

        fn log_error(&mut self, payload: Value) {
            self.error_logs.push(payload);
        }
    }

    #[test]
    fn pitch_fails_closed_when_pitch_rate_limiter_binding_is_missing() {
        let mut backend =
            MockPitchBackend::new(LimiterProbe::Allowed, LimiterProbe::BindingMissing);
        let cors = build_cors_headers(Some("https://cinemaclub.expo.app"), false);

        let reply = block_on_ready(execute_pitch_request(
            &mut backend,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            cors,
            "req-pitch-missing",
        ));

        assert_eq!(reply.status, 503);
        let body: Value = serde_json::from_str(&reply.body).unwrap();
        assert_eq!(body["error"], "Movie pitches are unavailable.");
        assert!(reply.headers.iter().any(
            |(k, v)| *k == "Access-Control-Allow-Origin" && v == "https://cinemaclub.expo.app"
        ));
        assert!(reply
            .headers
            .iter()
            .any(|(k, v)| *k == "X-Frame-Options" && v == "DENY"));
        assert_eq!(backend.tmdb_calls, 0);
        assert_eq!(backend.ai_calls, 0);
        assert_eq!(backend.error_logs.len(), 1);
        let log = &backend.error_logs[0];
        assert_eq!(log["kind"], "movie_pitch_error");
        assert_eq!(log["reason"], RATE_LIMITER_UNAVAILABLE_REASON);
        assert_eq!(log["binding"], PITCH_RATE_LIMITER_BINDING);
        assert_eq!(log["route"], "/api/movies/:id/pitch");
        assert_eq!(log["requestId"], "req-pitch-missing");
        assert!(!log.to_string().contains(FAKE_TMDB_TOKEN));
    }

    #[test]
    fn pitch_fails_closed_when_both_rate_limiter_bindings_are_missing() {
        let mut backend =
            MockPitchBackend::new(LimiterProbe::BindingMissing, LimiterProbe::BindingMissing);

        let reply = block_on_ready(execute_pitch_request(
            &mut backend,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-both-missing",
        ));

        assert_eq!(reply.status, 503);
        assert_eq!(backend.tmdb_calls, 0);
        assert_eq!(backend.ai_calls, 0);
        assert_eq!(backend.error_logs.len(), 2);
        assert_eq!(
            backend.error_logs[0]["reason"],
            RATE_LIMITER_UNAVAILABLE_REASON
        );
        assert_eq!(backend.error_logs[0]["binding"], RATE_LIMITER_BINDING);
        assert_eq!(
            backend.error_logs[1]["reason"],
            RATE_LIMITER_UNAVAILABLE_REASON
        );
        assert_eq!(backend.error_logs[1]["binding"], PITCH_RATE_LIMITER_BINDING);
        for log in &backend.error_logs {
            assert!(!log.to_string().contains(FAKE_TMDB_TOKEN));
        }
    }

    #[test]
    fn pitch_succeeds_and_caches_when_both_limiters_allow() {
        let mut backend = MockPitchBackend::new(LimiterProbe::Allowed, LimiterProbe::Allowed);

        let first = block_on_ready(execute_pitch_request(
            &mut backend,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-allow-1",
        ));
        assert_eq!(first.status, 200);
        assert_eq!(backend.tmdb_calls, 1);
        assert_eq!(backend.ai_calls, 1);
        assert_eq!(backend.probed_bindings.len(), 2);

        let second = block_on_ready(execute_pitch_request(
            &mut backend,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-allow-2",
        ));
        assert_eq!(second.status, 200);
        assert_eq!(backend.tmdb_calls, 1);
        assert_eq!(backend.ai_calls, 1);
        assert_eq!(backend.probed_bindings.len(), 2);
    }

    #[test]
    fn pitch_returns_429_when_either_limiter_denies() {
        let mut pitch_denied = MockPitchBackend::new(LimiterProbe::Allowed, LimiterProbe::Denied);
        let reply = block_on_ready(execute_pitch_request(
            &mut pitch_denied,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-pitch-429",
        ));
        assert_eq!(reply.status, 429);
        assert!(reply
            .headers
            .iter()
            .any(|(k, v)| *k == "Retry-After" && v == "60"));
        let body: Value = serde_json::from_str(&reply.body).unwrap();
        assert_eq!(body["parameters"]["retry_after"], 60);
        assert_eq!(pitch_denied.tmdb_calls, 0);
        assert_eq!(pitch_denied.ai_calls, 0);

        let mut api_denied = MockPitchBackend::new(LimiterProbe::Denied, LimiterProbe::Allowed);
        let reply = block_on_ready(execute_pitch_request(
            &mut api_denied,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-api-429",
        ));
        assert_eq!(reply.status, 429);
        assert!(reply
            .headers
            .iter()
            .any(|(k, v)| *k == "Retry-After" && v == "10"));
        let body: Value = serde_json::from_str(&reply.body).unwrap();
        assert_eq!(body["parameters"]["retry_after"], 10);
        assert_eq!(api_denied.probed_bindings, vec![RATE_LIMITER_BINDING]);
        assert_eq!(api_denied.tmdb_calls, 0);
        assert_eq!(api_denied.ai_calls, 0);
    }

    #[test]
    fn pitch_still_enforces_pitch_limiter_when_api_limiter_is_missing() {
        let mut allowed =
            MockPitchBackend::new(LimiterProbe::BindingMissing, LimiterProbe::Allowed);
        let reply = block_on_ready(execute_pitch_request(
            &mut allowed,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-api-missing-allow",
        ));
        assert_eq!(reply.status, 200);
        assert_eq!(allowed.ai_calls, 1);
        assert_eq!(allowed.error_logs.len(), 1);
        assert_eq!(allowed.error_logs[0]["binding"], RATE_LIMITER_BINDING);

        let mut denied = MockPitchBackend::new(LimiterProbe::BindingMissing, LimiterProbe::Denied);
        let reply = block_on_ready(execute_pitch_request(
            &mut denied,
            687163,
            "/api/movies/687163/pitch",
            &BTreeMap::new(),
            Vec::new(),
            "req-api-missing-deny",
        ));
        assert_eq!(reply.status, 429);
        assert!(reply
            .headers
            .iter()
            .any(|(k, v)| *k == "Retry-After" && v == "60"));
        assert_eq!(denied.ai_calls, 0);
        assert_eq!(denied.error_logs.len(), 1);
        assert_eq!(denied.error_logs[0]["binding"], RATE_LIMITER_BINDING);
    }
}
