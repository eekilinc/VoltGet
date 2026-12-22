import fs from 'fs';
import os from 'os';
import path from 'path';
import pino from 'pino';
import { redactSecrets } from '../security/secrets.js';

const isDev = !process.env.NODE_ENV || process.env.NODE_ENV === 'development';
const isTest = Boolean(process.env.VITEST);

function getLogFilePath(): string | null {
  if (isTest) return null;
  try {
    const base =
      process.platform === 'win32'
        ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
        : path.join(os.homedir(), '.config');
    const dir = path.join(base, 'voltget');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'voltget.log');
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) {
        fs.renameSync(file, path.join(dir, 'voltget.prev.log'));
      }
    } catch {}
    return file;
  } catch {
    return null;
  }
}

const logFilePath = getLogFilePath();

function appendFileLine(level: string, msg: string, meta?: Record<string, any>) {
  if (!logFilePath) return;
  try {
    const safeMeta = meta ? ' ' + JSON.stringify(redactSecrets(meta)) : '';
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${redactSecrets(msg)}${safeMeta}\n`;
    fs.appendFile(logFilePath, line, () => {});
  } catch {}
}

const logger = pino({
  hooks: {
    logMethod(args, method) {
      method.apply(this, args.map(value => redactSecrets(value)) as typeof args);
    },
  },
  level: process.env.LOG_LEVEL || (isDev ? 'debug' : 'info'),
  transport: isDev
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss Z',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
});

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

const log = {
  fatal: (msg: string, meta?: Record<string, any>) => {
    appendFileLine('fatal', msg, meta);
    logger.fatal(meta, msg);
  },
  error: (msg: string, meta?: Record<string, any>) => {
    appendFileLine('error', msg, meta);
    logger.error(meta, msg);
  },
  warn: (msg: string, meta?: Record<string, any>) => {
    appendFileLine('warn', msg, meta);
    logger.warn(meta, msg);
  },
  info: (msg: string, meta?: Record<string, any>) => {
    appendFileLine('info', msg, meta);
    logger.info(meta, msg);
  },
  debug: (msg: string, meta?: Record<string, any>) => logger.debug(meta, msg),
  trace: (msg: string, meta?: Record<string, any>) => logger.trace(meta, msg),
  child: (meta: Record<string, any>) => {
    const childLogger = logger.child(meta);
    return {
      fatal: (msg: string, m?: Record<string, any>) => {
        appendFileLine('fatal', msg, { ...meta, ...m });
        childLogger.fatal(m, msg);
      },
      error: (msg: string, m?: Record<string, any>) => {
        appendFileLine('error', msg, { ...meta, ...m });
        childLogger.error(m, msg);
      },
      warn: (msg: string, m?: Record<string, any>) => {
        appendFileLine('warn', msg, { ...meta, ...m });
        childLogger.warn(m, msg);
      },
      info: (msg: string, m?: Record<string, any>) => {
        appendFileLine('info', msg, { ...meta, ...m });
        childLogger.info(m, msg);
      },
      debug: (msg: string, m?: Record<string, any>) => childLogger.debug(m, msg),
      trace: (msg: string, m?: Record<string, any>) => childLogger.trace(m, msg),
    };
  },
};

export default log;
