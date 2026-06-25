import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import path from 'path';

const __dirname = path.resolve();

const logFormat = winston.format.printf(({ timestamp, level, message }) => {
    return `[${timestamp}] [${level.toUpperCase()}]: ${message}`;
});

const logger = winston.createLogger({
    level: 'debug',
    format: winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
        winston.format.errors({ stack: true }),
        logFormat
    ),
    transports: [
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.timestamp({ format: 'HH:mm:ss.SSS' }),
                logFormat
            )
        }),
        new DailyRotateFile({
            filename: path.join(__dirname, 'logs', 'merlin-%DATE%.log'),
            datePattern: 'YYYY-MM-DD',
            zippedArchive: false,
        })
    ]
});

export default logger;
