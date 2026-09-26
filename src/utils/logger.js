import pino from "pino";
import env from "../config/env.js";

const logger = pino(
  {
    level: env.LOG_LEVEL || "info",

    base: {
      service: "love-dating-api",
    },

    timestamp: pino.stdTimeFunctions.isoTime,
  },
  pino.transport({
    target: "pino-pretty",
    options: {
      colorize: true,
      translateTime: "SYS:standard",
      ignore: "pid,hostname",
    },
  })
);

export default logger;