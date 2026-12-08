/*
 * nadi_bridge - ground-station link (lowest priority).
 *
 * A tiny HTTP server: serves the dashboard and streams Nadi's state.
 *   GET  /                 dashboard (web/index.html); other files under web/ as static assets
 *   GET  /api/state        one JSON snapshot
 *   GET  /api/history      last 10 minutes at 1 Hz (measured, twin, sigma)
 *   GET  /api/stream       Server-Sent Events, 5 per second
 *   GET  /api/trace?since=N   execution trace of all processes (scheduler view)
 *   POST /api/fault?type=oil_filter_clog&ramp=120   (type=clear to repair)
 *   POST /api/chaos?cmd=hog|hang|crash|escalate
 *   POST /api/reset        start a new flight
 *
 * It only ever READS the onboard state (and writes the command mailbox).
 * If it dies or a slow client stalls it, the twin does not notice.
 */
#define _GNU_SOURCE
#include "../core/engine_model.h"
#include "nadi_shm.h"
#include "rt.h"
#include <arpa/inet.h>
#include <errno.h>
#include <math.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

static struct nadi_shm *g_shm;
static char g_web[512] = "web";

/* 1 Hz history so a freshly opened dashboard can draw the last minutes */
#define HIST_N 600
struct hsample { double t, meas[NADI_NCH], pred[NADI_NCH], sigma[NADI_NCH]; };
static struct hsample g_hist[HIST_N];
static int g_hn, g_hhead;
static pthread_mutex_t g_hmx = PTHREAD_MUTEX_INITIALIZER;

static void *sampler(void *arg)
{
    (void)arg;
    double last = -1;
    for (;;) {
        struct nadi_health h;
        if (SHM_READ(g_shm, health, &h) && h.t != last) {
            pthread_mutex_lock(&g_hmx);
            if (h.t < last) g_hn = g_hhead = 0;            /* new flight */
            struct hsample *x = &g_hist[g_hhead];
            x->t = h.t;
            memcpy(x->meas, h.meas, sizeof x->meas);
            memcpy(x->pred, h.pred, sizeof x->pred);
            memcpy(x->sigma, h.sigma, sizeof x->sigma);
            g_hhead = (g_hhead + 1) % HIST_N;
            if (g_hn < HIST_N) g_hn++;
            pthread_mutex_unlock(&g_hmx);
            last = h.t;
        }
        usleep(100000);
    }
    return NULL;
}

/* ------------------------------------------------------------- JSON --- */
struct jb { char *p; size_t n, cap; };
static void jprintf(struct jb *b, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
#include <stdarg.h>
static void jprintf(struct jb *b, const char *fmt, ...)
{
    va_list ap;
    for (;;) {
        va_start(ap, fmt);
        int k = vsnprintf(b->p + b->n, b->cap - b->n, fmt, ap);
        va_end(ap);
        if (k < 0) return;
        if (b->n + (size_t)k < b->cap) { b->n += k; return; }
        size_t nc = b->cap * 2 + k;
        char *np = realloc(b->p, nc);
        if (!np) return;
        b->p = np; b->cap = nc;
    }
}
static double fin(double x) { return isfinite(x) ? x : 0.0; }
static void jarr(struct jb *b, const char *name, const double *v, int n, const char *fmt)
{
    jprintf(b, "\"%s\":[", name);
    for (int i = 0; i < n; i++) { jprintf(b, i ? "," : ""); jprintf(b, fmt, fin(v[i])); }
    jprintf(b, "]");
}

static char *history_json(void)
{
    struct jb b = { malloc(65536), 0, 65536 };
    pthread_mutex_lock(&g_hmx);
    jprintf(&b, "[");
    for (int i = 0; i < g_hn; i++) {
        struct hsample *x = &g_hist[(g_hhead - g_hn + i + HIST_N) % HIST_N];
        jprintf(&b, "%s{\"t\":%.1f,", i ? "," : "", x->t);
        jarr(&b, "meas", x->meas, NADI_NCH, "%.3f"); jprintf(&b, ",");
        jarr(&b, "pred", x->pred, NADI_NCH, "%.3f"); jprintf(&b, ",");
        jarr(&b, "sigma", x->sigma, NADI_NCH, "%.4f"); jprintf(&b, "}");
    }
    jprintf(&b, "]");
    pthread_mutex_unlock(&g_hmx);
    return b.p;
}

static char *snapshot(void)
{
    struct nadi_frame f; struct nadi_health h; struct nadi_diag_out d; struct nadi_sup s;
    memset(&f, 0, sizeof f); memset(&h, 0, sizeof h); memset(&d, 0, sizeof d); memset(&s, 0, sizeof s);
    SHM_READ(g_shm, frame, &f);
    SHM_READ(g_shm, health, &h);
    SHM_READ(g_shm, diag, &d);
    SHM_READ(g_shm, sup, &s);
    uint64_t now = rt_now_ns();
    uint64_t dhb = __atomic_load_n(&g_shm->diag_heartbeat_ns, __ATOMIC_ACQUIRE);
    uint64_t thb = __atomic_load_n(&g_shm->twin_heartbeat_ns, __ATOMIC_ACQUIRE);

    struct jb b = { malloc(8192), 0, 8192 };
    jprintf(&b, "{\"t\":%.2f,\"warp\":%d,", f.t, f.warp);
    jprintf(&b, "\"inputs\":{\"throttle\":%.3f,\"alt_m\":%.0f,\"tas_ms\":%.1f,\"oat_c\":%.1f},",
            f.in.throttle, f.in.alt_m, f.in.tas_ms, f.in.oat_c);
    jprintf(&b, "\"truth\":{\"fault\":\"%s\",\"severity\":%.3f,\"onset_t\":%.1f},",
            nadi_fault_name[f.truth_fault < NADI_NFAULT ? f.truth_fault : 0], f.truth_severity, f.truth_onset_t);
    jprintf(&b, "\"channels\":[");
    for (int c = 0; c < NADI_NCH; c++) {
        double lo = nadi_redlines.lo[c], hi = nadi_redlines.hi[c];
        char los[24], his[24];
        if (lo < -1e8) snprintf(los, sizeof los, "null"); else snprintf(los, sizeof los, "%.2f", lo);
        if (hi > 1e8) snprintf(his, sizeof his, "null"); else snprintf(his, sizeof his, "%.2f", hi);
        jprintf(&b, "%s{\"name\":\"%s\",\"unit\":\"%s\",\"lo\":%s,\"hi\":%s}", c ? "," : "",
                nadi_ch_name[c], nadi_ch_unit[c], los, his);
    }
    jprintf(&b, "],");
    jprintf(&b, "\"health\":{\"t\":%.1f,\"level\":\"%s\",\"calib\":%.3f,\"score\":%.3f,\"worst\":%d,"
                "\"alert_t\":%.1f,\"alert_ch\":%d,\"redline_t\":%.1f,\"redline_ch\":%d,\"redline_now\":%d,\"unsure\":%d,",
            h.t, nadi_level_name[h.level & 3], fin(h.calib_progress), fin(h.score), h.worst_ch,
            h.alert_t, h.alert_ch, h.redline_t, h.redline_ch, h.redline_now, h.unsure);
    jarr(&b, "meas", h.meas, NADI_NCH, "%.3f"); jprintf(&b, ",");
    jarr(&b, "pred", h.pred, NADI_NCH, "%.3f"); jprintf(&b, ",");
    jarr(&b, "sigma", h.sigma, NADI_NCH, "%.4f"); jprintf(&b, ",");
    jarr(&b, "z", h.z, NADI_NCH, "%.3f"); jprintf(&b, ",");
    jarr(&b, "zf", h.zf, NADI_NCH, "%.3f"); jprintf(&b, ",");
    double cs[NADI_NCH];
    for (int c = 0; c < NADI_NCH; c++) cs[c] = (h.cpos[c] - h.cneg[c]) / NADI_CUSUM_H;
    jarr(&b, "cusum", cs, NADI_NCH, "%.3f");
    jprintf(&b, "},");
    jprintf(&b, "\"rt\":{\"loops\":%llu,\"misses\":%llu,\"stale\":%llu,\"period_min\":%.1f,\"period_avg\":%.2f,"
                "\"period_max\":%.1f,\"exec_avg\":%.2f,\"exec_max\":%.1f,\"policy\":\"%s\",\"prio\":%d,"
                "\"timer\":\"%s\",\"twin_alive\":%d,\"hist\":[",
            (unsigned long long)h.loops, (unsigned long long)h.deadline_misses,
            (unsigned long long)h.stale_frames, fin(h.period_us_min > 1e8 ? 0 : h.period_us_min),
            fin(h.period_us_avg), fin(h.period_us_max), fin(h.exec_us_avg), fin(h.exec_us_max),
            rt_policy_name(h.rt_policy), h.rt_priority, h.timer_kind ? "QNX timer pulse" : "clock_nanosleep",
            thb && now - thb < 500000000ull);
    for (int i = 0; i < NADI_HIST_BUCKETS; i++) jprintf(&b, "%s%u", i ? "," : "", h.period_hist[i]);
    jprintf(&b, "]},");
    jprintf(&b, "\"diag\":{\"cls\":\"%s\",\"label\":\"%s\",\"confidence\":%.3f,\"ttl_s\":%.0f,\"ttl_ch\":%d,"
                "\"runs\":%llu,\"policy\":\"%s\",\"budget_ms\":%.0f,\"period_ms\":%.0f,\"chaos\":%d,\"alive\":%d,"
                "\"esc\":{\"seq\":%u,\"req\":%d,\"got\":%d,\"err\":%d},",
            nadi_fault_name[d.cls >= 0 && d.cls < NADI_NFAULT ? d.cls : 0],
            nadi_fault_label[d.cls >= 0 && d.cls < NADI_NFAULT ? d.cls : 0],
            fin(d.confidence), fin(d.ttl_s), d.ttl_ch, (unsigned long long)d.runs,
            rt_policy_name(d.rt_policy), d.budget_ms, d.period_ms, d.chaos_active,
            dhb && now - dhb < 3000000000ull, d.esc_seq, d.esc_req, d.esc_got, d.esc_err);
    jarr(&b, "prob", d.prob, NADI_NFAULT, "%.3f");
    jprintf(&b, "},\"procs\":[");
    double wall = rt_wall_s();
    for (int i = 0; i < NADI_NPROC; i++)
        jprintf(&b, "%s{\"name\":\"%s\",\"pid\":%d,\"restarts\":%u,\"since_restart_s\":%.0f,\"reason\":\"%s\","
                    "\"runmask\":%llu,\"sectype\":\"%s\"}",
                i ? "," : "", nadi_proc_name[i], s.pid[i], s.restarts[i],
                s.last_restart_wall[i] > 0 ? wall - s.last_restart_wall[i] : -1.0, s.last_reason[i],
                (unsigned long long)s.runmask[i], s.sectype[i]);
    jprintf(&b, "],\"faults\":[");
    for (int k = 1; k < NADI_NFAULT; k++)
        jprintf(&b, "%s{\"id\":\"%s\",\"label\":\"%s\"}", k > 1 ? "," : "", nadi_fault_name[k], nadi_fault_label[k]);
    jprintf(&b, "],\"ncpu\":%d,\"secpol\":%d,\"twin_cpu\":%d,\"twin_cpu_moves\":%u,\"os\":\"%s\"}",
            s.ncpu, s.secpol, h.cpu, h.cpu_moves,
#ifdef __QNX__
            "QNX"
#else
            "Linux (development build)"
#endif
    );
    return b.p;
}

/* ------------------------------------------------------------- HTTP --- */
static void send_all(int fd, const char *p, size_t n)
{
    while (n) {
        ssize_t k = send(fd, p, n, MSG_NOSIGNAL);
        if (k <= 0) return;
        p += k; n -= k;
    }
}

static void reply(int fd, int code, const char *type, const char *body, size_t n)
{
    char hdr[256];
    int k = snprintf(hdr, sizeof hdr,
        "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %zu\r\n"
        "Cache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        code, code == 200 ? "OK" : (code == 404 ? "Not Found" : "Bad Request"), type, n);
    send_all(fd, hdr, k);
    send_all(fd, body, n);
}

static const char *qparam(const char *q, const char *key, char *out, size_t cap)
{
    out[0] = 0;
    if (!q) return out;
    size_t kl = strlen(key);
    for (const char *p = q; p && *p; ) {
        if (!strncmp(p, key, kl) && p[kl] == '=') {
            p += kl + 1;
            size_t i = 0;
            while (*p && *p != '&' && *p != ' ' && i + 1 < cap) out[i++] = *p++;
            out[i] = 0;
            return out;
        }
        p = strchr(p, '&');
        if (p) p++;
    }
    return out;
}

static const char *mime_of(const char *name)
{
    const char *e = strrchr(name, '.');
    if (!e) return "application/octet-stream";
    if (!strcmp(e, ".html")) return "text/html; charset=utf-8";
    if (!strcmp(e, ".js") || !strcmp(e, ".mjs")) return "text/javascript; charset=utf-8";
    if (!strcmp(e, ".css")) return "text/css; charset=utf-8";
    if (!strcmp(e, ".json")) return "application/json";
    if (!strcmp(e, ".svg")) return "image/svg+xml";
    if (!strcmp(e, ".png")) return "image/png";
    if (!strcmp(e, ".woff2")) return "font/woff2";
    return "application/octet-stream";
}

/* Any file under the web directory, no "..", no hidden files. */
static int static_ok(const char *url)
{
    size_t L = strlen(url);
    if (url[0] != '/' || L < 2 || url[L - 1] == '/' || strstr(url, "//") || strstr(url, "..") || strstr(url, "/.")) return 0;
    for (const char *p = url; *p; p++)
        if (!((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') || (*p >= '0' && *p <= '9') ||
              *p == '/' || *p == '.' || *p == '_' || *p == '-')) return 0;
    return 1;
}

static void serve_file(int fd, const char *name, const char *type)
{
    char path[700];
    snprintf(path, sizeof path, "%s/%s", g_web, name);
    FILE *f = fopen(path, "rb");
    if (!f) { const char *m = "dashboard file not found\n"; reply(fd, 404, "text/plain", m, strlen(m)); return; }
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    char *buf = malloc(n > 0 ? n : 1);
    size_t got = fread(buf, 1, n, f);
    fclose(f);
    reply(fd, 200, type, buf, got);
    free(buf);
}

static void *client(void *arg)
{
    int fd = (int)(intptr_t)arg;
    char req[2048];
    /* Read until the end of the request headers: through an ssh tunnel or a slow
       link the request can arrive in several pieces. */
    struct timeval tv = { 5, 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    ssize_t n = 0;
    while (n < (ssize_t)sizeof req - 1) {
        ssize_t k = recv(fd, req + n, sizeof req - 1 - n, 0);
        if (k <= 0) break;
        n += k;
        req[n] = 0;
        if (strstr(req, "\r\n\r\n")) break;
    }
    if (n <= 0) { close(fd); return NULL; }
    req[n] = 0;
    char method[8] = {0}, url[512] = {0};
    sscanf(req, "%7s %511s", method, url);
    char *q = strchr(url, '?');
    if (q) *q++ = 0;
    char v[64], r[32];

    if (!strcmp(url, "/") || !strcmp(url, "/index.html")) {
        serve_file(fd, "index.html", "text/html; charset=utf-8");
    } else if (!strcmp(url, "/api/state")) {
        char *s = snapshot();
        reply(fd, 200, "application/json", s, strlen(s));
        free(s);
    } else if (!strcmp(url, "/api/history")) {
        char *s = history_json();
        reply(fd, 200, "application/json", s, strlen(s));
        free(s);
    } else if (!strcmp(url, "/api/stream")) {
        const char *h = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\n"
                        "Access-Control-Allow-Origin: *\r\nConnection: keep-alive\r\n\r\n";
        send_all(fd, h, strlen(h));
        int my_prio = rt_current_prio();
        for (;;) {
            uint64_t t0 = rt_now_ns();
            char *s = snapshot();
            size_t len = strlen(s);
            char *msg = malloc(len + 16);
            int k = snprintf(msg, len + 16, "data: %s\n\n", s);
            ssize_t w = send(fd, msg, k, MSG_NOSIGNAL);
            free(msg); free(s);
            nadi_trace(g_shm, TR_BRIDGE, my_prio, TRK_RUN, t0, rt_now_ns(), 0);
            if (w <= 0) break;
            usleep(200000);
        }
    } else if (!strcmp(url, "/api/trace")) {
        /* Execution trace since event `since`: [who, prio, kind, start_us, dur_us, aux, cpu].
           start_us is on the target's monotonic clock; now_us is that clock at the
           time of the reply, so a client can map events onto its own clock with one offset. */
        qparam(q, "since", v, sizeof v);
        uint64_t head = __atomic_load_n(&g_shm->trace.head, __ATOMIC_ACQUIRE);
        uint64_t since = strtoull(v, NULL, 10);
        const uint64_t maxn = 4000;
        if (since > head || head - since > maxn) since = head > maxn ? head - maxn : 0;
        uint64_t now = rt_now_ns();
        size_t cap = 64 + (head - since) * 64;
        char *out = malloc(cap);
        size_t n = (size_t)snprintf(out, cap, "{\"head\":%llu,\"now_us\":%llu,\"ev\":[",
                                    (unsigned long long)head, (unsigned long long)(now / 1000));
        int first = 1;
        for (uint64_t i = since; i < head; i++) {
            const struct nadi_trace_ev *e = &g_shm->trace.ev[i % NADI_TRACE_N];
            if (__atomic_load_n(&e->seq, __ATOMIC_ACQUIRE) != i + 1) continue;
            unsigned long long st = e->t0_ns / 1000;
            long long du = ((long long)e->t1_ns - (long long)e->t0_ns) / 1000;
            if (du < 0) continue;
            n += (size_t)snprintf(out + n, cap - n, "%s[%u,%u,%u,%llu,%lld,%u,%u]", first ? "" : ",",
                                  e->who, e->prio, e->kind, st, du, e->aux, e->cpu);
            first = 0;
            if (n + 80 > cap) break;
        }
        n += (size_t)snprintf(out + n, cap - n, "]}");
        reply(fd, 200, "application/json", out, n);
        free(out);
    } else if (!strcmp(url, "/api/fault")) {
        qparam(q, "type", v, sizeof v);
        qparam(q, "ramp", r, sizeof r);
        int f = -2;
        if (!strcmp(v, "clear")) f = -1;
        for (int k = 1; k < NADI_NFAULT; k++) if (!strcmp(v, nadi_fault_name[k])) f = k;
        if (f == -2) { reply(fd, 400, "text/plain", "unknown fault\n", 14); }
        else {
            double ramp = atof(r);
            SHM_WRITE(g_shm, cmd, { g_shm->cmd.fault = f; g_shm->cmd.ramp_s = ramp > 0 ? ramp : 120; g_shm->cmd.fault_seq++; });
            reply(fd, 200, "application/json", "{\"ok\":true}", 11);
        }
    } else if (!strcmp(url, "/api/chaos")) {
        qparam(q, "cmd", v, sizeof v);
        int c = !strcmp(v, "hog") ? CHAOS_HOG : !strcmp(v, "hang") ? CHAOS_HANG :
                !strcmp(v, "crash") ? CHAOS_CRASH : !strcmp(v, "escalate") ? CHAOS_ESCALATE : 0;
        if (!c) reply(fd, 400, "text/plain", "unknown chaos\n", 14);
        else {
            SHM_WRITE(g_shm, cmd, { g_shm->cmd.chaos = c; g_shm->cmd.chaos_seq++; });
            reply(fd, 200, "application/json", "{\"ok\":true}", 11);
        }
    } else if (!strcmp(url, "/api/reset")) {
        SHM_WRITE(g_shm, cmd, g_shm->cmd.reset_seq++);
        reply(fd, 200, "application/json", "{\"ok\":true}", 11);
    } else if (!strcmp(method, "GET") && static_ok(url)) {
        serve_file(fd, url + 1, mime_of(url));
    } else {
        reply(fd, 404, "text/plain", "not found\n", 10);
    }
    close(fd);
    return NULL;
}

int main(int argc, char **argv)
{
    int port = 8080;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-p") && i + 1 < argc) port = atoi(argv[++i]);
        else if (!strcmp(argv[i], "-d") && i + 1 < argc) snprintf(g_web, sizeof g_web, "%s", argv[++i]);
    }
    signal(SIGPIPE, SIG_IGN);
    rt_set_background(10);
    g_shm = nadi_shm_open(0);
    if (!g_shm) { fprintf(stderr, "nadi_bridge: shared memory not found\n"); return 1; }

    int s = socket(AF_INET, SOCK_STREAM, 0);
    int one = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    struct sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons(port);
    a.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(s, (struct sockaddr *)&a, sizeof a) || listen(s, 16)) {
        fprintf(stderr, "nadi_bridge: port %d: %s\n", port, strerror(errno));
        return 1;
    }
    pthread_t smp;
    pthread_create(&smp, NULL, sampler, NULL);
    printf("nadi_bridge: dashboard on port %d (web dir %s)\n", port, g_web);
    fflush(stdout);
    for (;;) {
        int c = accept(s, NULL, NULL);
        if (c < 0) continue;
        pthread_t th;
        pthread_attr_t at;
        pthread_attr_init(&at);
        pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED);
        if (pthread_create(&th, &at, client, (void *)(intptr_t)c) != 0) close(c);
        pthread_attr_destroy(&at);
    }
}
