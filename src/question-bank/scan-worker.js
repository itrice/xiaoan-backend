import {
  processQuestionAnalysis,
  processQuestionScan
} from "./scan-service.js";
import { runWithTenantContext } from "../database.js";

export class QuestionScanWorker {
  constructor({
    repository,
    attachmentStore,
    scanner,
    logger = console
  }) {
    this.repository = repository;
    this.attachmentStore = attachmentStore;
    this.scanner = scanner;
    this.logger = logger;
    this.running = new Map();
    this.started = false;
  }

  start() {
    if (this.started) return [];
    this.started = true;
    const recovered = this.repository.recoverQuestionScanTasks();
    for (const scanId of recovered) this.enqueue(scanId);
    return recovered;
  }

  enqueue(scanId) {
    const id = Number(scanId);
    if (!Number.isInteger(id) || id <= 0 || this.running.has(id)) {
      return this.running.get(id)?.promise || null;
    }
    const controller = new AbortController();
    const promise = new Promise((resolve) => {
      setImmediate(resolve);
    })
      .then(() => {
        const workItem = this.repository.getQuestionScanWorkItem(id);
        const process =
          workItem?.operation === "analysis"
            ? processQuestionAnalysis
            : processQuestionScan;
        const context = workItem?.familyId
          ? Object.freeze({
              familyId: Number(workItem.familyId),
              studentId: Number(workItem.studentId),
              userId: null,
              role: "scan_worker",
              sessionId: null,
              source: "scan_worker"
            })
          : null;
        return runWithTenantContext(context, () =>
          process({
            repository: this.repository,
            attachmentStore: this.attachmentStore,
            scanner: this.scanner,
            scanId: id,
            signal: controller.signal
          })
        );
      })
      .catch((error) => {
        this.logger.warn?.("[question-scan] 后台任务异常", {
          scanId: id,
          code: error?.code || "UNKNOWN"
        });
        try {
          this.repository.failQuestionScanTask(id, {
            code: error?.code || "SCAN_FAILED",
            message: error?.message || "题目扫描失败，请重试"
          });
        } catch {
          // Shutdown may close the database after cancellation aborts the job.
        }
      })
      .finally(() => {
        this.running.delete(id);
      });
    this.running.set(id, { promise, controller });
    return promise;
  }

  cancel(scanId) {
    const scan = this.repository.cancelQuestionScanTask(scanId);
    const controller = this.running.get(Number(scanId))?.controller;
    if (controller) controller.abort();
    return scan;
  }

  async stop(timeoutMs = 3000) {
    const running = [...this.running.values()];
    for (const entry of running) {
      entry.controller.abort();
    }
    await Promise.race([
      Promise.allSettled(running.map((entry) => entry.promise)),
      new Promise((resolve) => setTimeout(resolve, timeoutMs))
    ]);
    this.running.clear();
  }
}
