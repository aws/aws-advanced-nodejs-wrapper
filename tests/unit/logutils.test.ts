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

import { AwsWrapperLogger, logger } from "../../common/logutils";

describe("AwsWrapperLogger", () => {
  const initialLevel = logger.level;
  let lines: [string, string][];

  beforeEach(() => {
    lines = [];
    AwsWrapperLogger.setLogHandler((level, message) => lines.push([level, message]));
  });

  afterEach(() => {
    AwsWrapperLogger.setLogHandler(undefined);
    AwsWrapperLogger.setLevel(initialLevel);
  });

  it("sets the log level from code", () => {
    AwsWrapperLogger.setLevel("debug");

    expect(logger.level).toBe("debug");
  });

  it("sends only the lines that pass the log level to the handler", () => {
    AwsWrapperLogger.setLevel("info");

    logger.error("error line");
    logger.info("info line");
    logger.debug("debug line");
    logger.log("warn", "warn line");
    logger.log("silly", "silly line");

    expect(lines).toEqual([
      ["error", "error line"],
      ["info", "info line"],
      ["warn", "warn line"]
    ]);
  });

  it("writes to the console again without a handler", () => {
    AwsWrapperLogger.setLevel("warn");
    AwsWrapperLogger.setLogHandler(undefined);

    logger.warn("console line");

    expect(lines).toEqual([]);
  });
});
