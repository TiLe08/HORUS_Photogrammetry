"""Background jobs (photogrammetry, import, detection, export). Polled by the UI."""
from __future__ import annotations
import threading, time, traceback, uuid
from typing import Callable

_jobs: dict[str, "Job"] = {}
_lock = threading.Lock()


class Cancelled(Exception):
    pass


class Job:
    def __init__(self, project: str, kind: str):
        self.id = uuid.uuid4().hex[:12]
        self.project, self.kind = project, kind
        self.state = "queued"          # queued, running, done, error, cancelled
        self.progress = 0.0
        self.message = ""
        self.stage = ""
        self.result = None
        self.error = None
        self.log_tail: list[str] = []
        self.started = time.time()
        self.finished = None
        self.cancel_requested = False
        self.activity = None           # live detail of long steps (files done/total, CPU use, stall warning)
        self.on_cancel: Callable[[], None] | None = None

    def update(self, progress: float | None = None, message: str | None = None, stage: str | None = None):
        if self.cancel_requested:
            raise Cancelled()
        if progress is not None:
            self.progress = max(0.0, min(100.0, progress))
        if message is not None:
            self.message = message
        if stage is not None:
            self.stage = stage

    def log(self, line: str):
        self.log_tail.append(line.rstrip()[:400])
        del self.log_tail[:-60]

    def to_dict(self) -> dict:
        el = (self.finished or time.time()) - self.started
        eta = None
        if self.state == "running" and self.progress > 3:
            eta = el * (100 - self.progress) / self.progress
        return {"id": self.id, "project": self.project, "kind": self.kind, "state": self.state,
                "progress": round(self.progress, 1), "message": self.message, "stage": self.stage,
                "error": self.error, "result": self.result, "activity": self.activity, "elapsed": round(el), "eta": round(eta) if eta else None,
                "log": self.log_tail[-25:]}


def start(project: str, kind: str, fn: Callable[[Job], object], exclusive: bool = True) -> Job:
    with _lock:
        if exclusive:
            for j in _jobs.values():
                if j.project == project and j.kind == kind and j.state in ("queued", "running"):
                    raise RuntimeError("busy")
        job = Job(project, kind)
        _jobs[job.id] = job

    def run():
        job.state = "running"
        try:
            job.result = fn(job)
            job.state = "done"
            job.progress = 100.0
        except Cancelled:
            job.state = "cancelled"
        except Exception as exc:  # reported to the UI with the traceback tail in the log
            job.state = "error"
            job.error = str(exc) or exc.__class__.__name__
            for line in traceback.format_exc().splitlines()[-12:]:
                job.log(line)
        finally:
            job.finished = time.time()

    threading.Thread(target=run, daemon=True, name=f"job-{kind}-{job.id}").start()
    return job


def get(job_id: str) -> Job | None:
    return _jobs.get(job_id)


def for_project(project: str) -> list[dict]:
    return [j.to_dict() for j in sorted(_jobs.values(), key=lambda j: j.started) if j.project == project][-20:]


def cancel(job_id: str) -> bool:
    j = _jobs.get(job_id)
    if not j or j.state not in ("queued", "running"):
        return False
    j.cancel_requested = True
    if j.on_cancel:
        try:
            j.on_cancel()
        except Exception:
            pass
    return True
