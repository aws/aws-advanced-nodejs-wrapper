/*
  Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 
  Licensed under the Apache License, Version 2.0 (the "License").
  You may not use this file except in compliance with the License.
  You may obtain a copy of the License at
 
  http://www.apache.org/licenses/LICENSE-2.0
 
  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
*/

import { createLogger, format, transports } from "winston";
import dotenv from "dotenv";

const { combine, timestamp, printf, colorize } = format;

dotenv.config();

const logLevel = process.env.LOG_LEVEL;

export enum levels {
  error,
  warn,
  help,
  data,
  info,
  debug,
  prompt,
  verbose,
  input,
  silly
}

export function uniqueId(prefix: string): string {
  return `${prefix}${Math.random().toString(16).slice(2)}`;
}

/**
 * Receives a log line of the wrapper. `level` is the name of the log level, for example `"warn"`.
 */
export type AwsWrapperLogHandler = (level: string, message: string) => void;

export class AwsWrapperLogger {
  private static readonly logger = createLogger({
    format: combine(
      colorize(),
      timestamp(),
      printf((info) => {
        return `${info.timestamp} [${info.level}]: ${info.message}`;
      })
    ),
    transports: [new transports.Console()],
    level: logLevel ? logLevel : "warn"
  });

  private static handler: AwsWrapperLogHandler | undefined;

  /**
   * Sets the log level of the wrapper. The value replaces the level from the `LOG_LEVEL` environment variable.
   */
  static setLevel(level: string): void {
    AwsWrapperLogger.logger.level = level;
  }

  /**
   * Sends each log line that passes the log level to the handler, instead of the console.
   * Use this to write the wrapper's log lines with the logger of the application.
   * Pass `undefined` to write to the console again.
   */
  static setLogHandler(handler: AwsWrapperLogHandler | undefined): void {
    AwsWrapperLogger.handler = handler;
  }

  get level() {
    return AwsWrapperLogger.logger.level;
  }

  log(logLevel: string, message: string) {
    if (AwsWrapperLogger.handler) {
      if (levels[logLevel as keyof typeof levels] <= levels[AwsWrapperLogger.logger.level as keyof typeof levels]) {
        AwsWrapperLogger.handler(logLevel, message);
      }
      return;
    }
    AwsWrapperLogger.logger.log(logLevel, message);
  }

  error(message: string) {
    this.write("error", message);
  }

  warn(message: string) {
    this.write("warn", message);
  }

  info(message: string) {
    this.write("info", message);
  }

  verbose(message: string) {
    this.write("verbose", message);
  }

  debug(message: string) {
    this.write("debug", message);
  }

  silly(message: string) {
    this.write("silly", message);
  }

  private write(level: keyof typeof levels, message: string) {
    if (levels[AwsWrapperLogger.logger.level as keyof typeof levels] >= levels[level]) {
      if (AwsWrapperLogger.handler) {
        AwsWrapperLogger.handler(level, message);
      } else {
        AwsWrapperLogger.logger.log(level, message);
      }
    }
  }
}

export const logger = new AwsWrapperLogger();
