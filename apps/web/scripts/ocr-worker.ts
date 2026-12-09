import { logger } from '../src/lib/logging'
import { startPdfOcrOutboxDrainer, stopOcrQueue } from '../src/lib/ocr/queue'
import { startOcrWorker } from '../src/lib/ocr/worker-runtime'
import { startMaintenance, startWorkerHeartbeat } from '../src/lib/maintenance'
import { databasePool } from '../src/lib/database/connection'
import { assertDatabaseSchema } from '../src/lib/database/schema'
import {
  startContextOutboxDrainer,
  startContextWorker,
} from '../src/lib/chat/context-jobs'

try {
  await assertDatabaseSchema(databasePool)
  await startOcrWorker()
  await startContextWorker()
} catch (error) {
  logger.error('ocr.worker_start_failed', { error })
  process.exit(1)
}

let stopping = false
const stopMaintenance = startMaintenance()
const stopHeartbeat = startWorkerHeartbeat()
const stopContextOutbox = startContextOutboxDrainer()
const stopPdfOcrOutbox = startPdfOcrOutboxDrainer()
async function shutdown(signal: string) {
  if (stopping) return
  stopping = true
  logger.info('ocr.worker_shutdown_requested', { signal })
  await stopMaintenance()
  await stopHeartbeat()
  await stopContextOutbox()
  await stopPdfOcrOutbox()
  await stopOcrQueue()
  await databasePool.end().catch(() => {})
  process.exit(0)
}

process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))
