"""Idle CPU and private memory of resident contenders, measured in parallel jobs over a long window.

usage: python harness\\measure_idle.py <contender,contender,...> [--minutes 10] [--out file.json]

Each contender runs in its own Job Object with an empty HOME and a unique SID/port/token (see iso.py). After the health answer and a
20 s settle, the job's CPU seconds and the summed private working set (USS, without conhost.exe) are sampled every 15 s for the whole
window. The jobs idle side by side; CPU comes from each job's own accounting, so they do not mix.
"""
import argparse
import json
import os
import secrets
import sys
import tempfile
import time

import psutil

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import iso  # noqa: E402
import jobrun  # noqa: E402
import load  # noqa: E402
from measure_slice import _wait_listening  # noqa: E402

SAMPLE_EVERY_S = 15
SETTLE_S = 20


def private_ws_mb(job):
    """Summed private working set (USS) of the job's processes except conhost.exe, in MB."""
    total = 0
    for pid in job.pids():
        if job._is_console_host(pid):
            continue
        try:
            total += psutil.Process(pid).memory_full_info().uss
        except psutil.Error:
            pass
    return total / 1048576


def start(name):
    """Launches one contender isolated; returns its live handles."""
    spec = iso.CONTENDERS[name]
    home = tempfile.mkdtemp(prefix="tgnl-idle-home-")
    out_dir = tempfile.mkdtemp(prefix="tgnl-idle-out-")
    sid, port, token = iso.unique_sid(name), iso.free_port(), secrets.token_hex(24)
    extra = None
    if spec["kind"] == "daemon":
        iso.write_http_token(home, token)
        extra = iso.daemon_env(port)
    env = iso.iso_env(home, sid, extra)
    cmd = spec["cmd"]() + ([] if spec["kind"] == "daemon" else ["--port", str(port), "--token", token])
    log = open(os.path.join(out_dir, "stdout.log"), "wb")
    job = jobrun.Job("none")
    proc = job.launch(cmd, env=env, cwd=out_dir, stdout=log)
    t0 = job.started
    listening = _wait_listening(proc, port, t0)
    if listening is None:
        raise RuntimeError(f"{name} did not listen")
    client = load.Client(port, token)
    status, body = client.health()
    client.close()
    if status != 200 or json.loads(body).get("pid") not in job.pids():
        raise RuntimeError(f"{name}: bad health {status}")
    return {"name": name, "job": job, "proc": proc, "home": home, "out_dir": out_dir, "sid": sid, "log": log,
            "start_ms": round(listening, 1)}


def stop(h):
    """Closes the job (kills only its own processes) and removes the temp folders."""
    h["job"].close()
    h["log"].close()
    time.sleep(0.3)
    iso.remove_own_locks(h["sid"])
    iso.rmtree_retry(h["home"])
    iso.rmtree_retry(h["out_dir"])


def main():
    """CLI entry: one round with all requested contenders idling together."""
    ap = argparse.ArgumentParser()
    ap.add_argument("contenders")
    ap.add_argument("--minutes", type=float, default=10)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    iso.check_environment()
    names = a.contenders.split(",")
    before = iso.real_endpoint_stat()
    handles = [start(n) for n in names]
    result = {"minutes": a.minutes, "load_start": jobrun.machine_load(), "contenders": {}}
    try:
        time.sleep(SETTLE_S)
        base = {h["name"]: h["job"].cpu_seconds() for h in handles}
        series = {h["name"]: [] for h in handles}
        t_start = time.time()
        while time.time() - t_start < a.minutes * 60:
            time.sleep(SAMPLE_EVERY_S)
            for h in handles:
                if h["proc"].poll() is not None:
                    raise RuntimeError(f"{h['name']} exited during idle")
                series[h["name"]].append({"t": round(time.time() - t_start), "cpu_s": round(h["job"].cpu_seconds() - base[h["name"]], 4),
                                          "uss_mb": round(private_ws_mb(h["job"]), 2),
                                          "ws_ex_conhost_mb": round(h["job"].working_set_mb(exclude_console_host=True), 2)})
        window = time.time() - t_start
        for h in handles:
            s = series[h["name"]]
            cpu = s[-1]["cpu_s"]
            result["contenders"][h["name"]] = {
                "start_to_listening_ms": h["start_ms"], "window_s": round(window), "idle_cpu_s": cpu,
                "idle_cpu_pct_of_one_core": round(cpu / window * 100, 5),
                "uss_mb_median": sorted(x["uss_mb"] for x in s)[len(s) // 2],
                "ws_ex_conhost_mb_median": sorted(x["ws_ex_conhost_mb"] for x in s)[len(s) // 2],
                "series": s}
    finally:
        result["load_end"] = jobrun.machine_load()
        for h in handles:
            stop(h)
    after = iso.real_endpoint_stat()
    result["real_endpoint_unchanged"] = before == after
    iso.dump_json(a.out, result)
    for n, r in result["contenders"].items():
        print(n, {k: v for k, v in r.items() if k != "series"}, flush=True)
    print("real daemon endpoint unchanged:", before == after)


if __name__ == "__main__":
    main()
