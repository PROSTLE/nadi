/*
 * nadi_super - starts Nadi and keeps it alive.
 *
 * Creates the shared state, launches the four processes and restarts any
 * that exits. nadi_diag is also watched through its heartbeat: if it hangs
 * for 3 s it is killed and restarted. Every restart is published so the
 * dashboard (and the demo video) can show it.
 *
 * On QNX the microkernel is what makes this cheap: drivers, the twin and
 * the diagnosis are ordinary processes with separate address spaces, so a
 * crash in one cannot corrupt another, and a restart takes milliseconds.
 *
 *   nadi_super [-d web_dir] [-p port] [-s engine_seed] [-w warp]
 */
#define _GNU_SOURCE
#include "nadi_shm.h"
#include "rt.h"
#include <errno.h>
#include <libgen.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static char g_dir[512];
static char *g_args[NADI_NPROC][8];
static struct nadi_shm *g_shm;
static int g_hb_killed;
static volatile sig_atomic_t g_stop;
static void on_sig(int s) { (void)s; g_stop = 1; }

static int launch(int i)
{
    char path[640];
    snprintf(path, sizeof path, "%s/%s", g_dir, nadi_proc_name[i]);
    g_args[i][0] = path;
    pid_t pid;
    int rc = posix_spawn(&pid, path, NULL, NULL, g_args[i], environ);
    if (rc != 0) { fprintf(stderr, "nadi_super: cannot start %s: %s\n", path, strerror(rc)); return -1; }
    return pid;
}

static void note_restart(int i, const char *why)
{
    SHM_WRITE(g_shm, sup, {
        g_shm->sup.restarts[i]++;
        g_shm->sup.last_restart_wall[i] = rt_wall_s();
        snprintf(g_shm->sup.last_reason[i], sizeof g_shm->sup.last_reason[i], "%s", why);
    });
    printf("nadi_super: restarted %s (%s)\n", nadi_proc_name[i], why);
    fflush(stdout);
}

int main(int argc, char **argv)
{
    const char *web = NULL, *port = "8080", *seed = "42", *warp = "8";
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-d") && i + 1 < argc) web = argv[++i];
        else if (!strcmp(argv[i], "-p") && i + 1 < argc) port = argv[++i];
        else if (!strcmp(argv[i], "-s") && i + 1 < argc) seed = argv[++i];
        else if (!strcmp(argv[i], "-w") && i + 1 < argc) warp = argv[++i];
    }
    char self[512];
    snprintf(self, sizeof self, "%s", argv[0]);
    snprintf(g_dir, sizeof g_dir, "%s", dirname(self));
    char webdef[600];
    if (!web) { snprintf(webdef, sizeof webdef, "%s/../web", g_dir); web = webdef; }

    signal(SIGINT, on_sig);
    signal(SIGTERM, on_sig);
    signal(SIGPIPE, SIG_IGN);

    nadi_shm_unlink();
    g_shm = nadi_shm_open(1);
    if (!g_shm) { perror("nadi_super: shm"); return 1; }
    SHM_WRITE(g_shm, sup, g_shm->sup.start_wall = rt_wall_s());
    rt_set_fifo(40);

    static char *eng[] = { NULL, "-s", NULL, "-w", NULL, NULL };
    eng[2] = (char *)seed; eng[4] = (char *)warp;
    static char *br[] = { NULL, "-d", NULL, "-p", NULL, NULL };
    br[2] = (char *)web; br[4] = (char *)port;
    memcpy(g_args[P_ENGINE], eng, sizeof eng);
    g_args[P_TWIN][1] = NULL;
    g_args[P_DIAG][1] = NULL;
    memcpy(g_args[P_BRIDGE], br, sizeof br);

    pid_t pid[NADI_NPROC];
    /* twin first, so it is waiting when the first frame arrives */
    int order[NADI_NPROC] = { P_TWIN, P_DIAG, P_ENGINE, P_BRIDGE };
    for (int k = 0; k < NADI_NPROC; k++) {
        int i = order[k];
        pid[i] = launch(i);
        usleep(50000);
    }
    SHM_WRITE(g_shm, sup, for (int i = 0; i < NADI_NPROC; i++) g_shm->sup.pid[i] = pid[i]);
    printf("nadi_super: Nadi is up. Dashboard: http://<this-machine>:%s/\n", port);
    fflush(stdout);

    int my_prio = rt_current_prio();
    while (!g_stop) {
        usleep(100000);
        uint64_t t_loop = rt_now_ns();
        int status;
        pid_t dead;
        while ((dead = waitpid(-1, &status, WNOHANG)) > 0) {
            for (int i = 0; i < NADI_NPROC; i++) {
                if (pid[i] != dead) continue;
                char why[48];
                if (i == P_DIAG && g_hb_killed) { snprintf(why, sizeof why, "hung: heartbeat lost, killed"); g_hb_killed = 0; }
                else if (WIFSIGNALED(status)) snprintf(why, sizeof why, "killed by signal %d", WTERMSIG(status));
                else snprintf(why, sizeof why, "exited with %d", WEXITSTATUS(status));
                if (g_stop) break;
                uint64_t t_re = rt_now_ns();
                pid[i] = launch(i);
                note_restart(i, why);
                nadi_trace(g_shm, TR_SUPER, my_prio, TRK_RESTART, t_re, rt_now_ns(), (uint32_t)i);
                SHM_WRITE(g_shm, sup, g_shm->sup.pid[i] = pid[i]);
            }
        }
        /* diag heartbeat watchdog */
        uint64_t hb = __atomic_load_n(&g_shm->diag_heartbeat_ns, __ATOMIC_ACQUIRE);
        if (hb && rt_now_ns() - hb > 3000000000ull && pid[P_DIAG] > 0) {
            printf("nadi_super: nadi_diag missed its heartbeat for 3 s, killing it\n");
            g_hb_killed = 1;
            kill(pid[P_DIAG], SIGKILL);
            __atomic_store_n(&g_shm->diag_heartbeat_ns, 0, __ATOMIC_RELEASE);
            SHM_WRITE(g_shm, diag, g_shm->diag.chaos_active = 0);
        }
        nadi_trace(g_shm, TR_SUPER, my_prio, TRK_RUN, t_loop, rt_now_ns(), 0);
    }
    for (int i = 0; i < NADI_NPROC; i++) if (pid[i] > 0) kill(pid[i], SIGTERM);
    usleep(200000);
    for (int i = 0; i < NADI_NPROC; i++) if (pid[i] > 0) kill(pid[i], SIGKILL);
    while (waitpid(-1, NULL, WNOHANG) > 0) {}
    nadi_shm_unlink();
    return 0;
}
