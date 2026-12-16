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

import { DatabaseDialect } from "../database_dialect/database_dialect";
import { TransactionIsolationLevel } from "./transaction_isolation_level";
import { DriverDialect } from "../driver_dialect/driver_dialect";

export class SqlMethodUtils {
  static doesOpenTransaction(sql: string) {
    const firstStatement = SqlMethodUtils.getFirstSqlStatement(sql);
    if (!firstStatement) {
      return false;
    }
    return firstStatement.toLowerCase().startsWith("start transaction") || firstStatement.toLowerCase().startsWith("begin");
  }

  static doesCloseTransaction(sql: string) {
    const firstStatement = SqlMethodUtils.getFirstSqlStatement(sql);
    if (!firstStatement) {
      return false;
    }
    return (
      firstStatement.toLowerCase().startsWith("commit") ||
      firstStatement.toLowerCase().startsWith("rollback") ||
      firstStatement.toLowerCase().startsWith("end") ||
      firstStatement.toLowerCase().startsWith("abort")
    );
  }

  static doesSetReadOnly(statements: string[], dialect: DatabaseDialect): boolean | undefined {
    let readOnly;
    for (const statement of statements) {
      const cleanStatement = statement
        .toLowerCase()
        .replaceAll(/\s*\/\*(.*?)\*\/\s*/gi, " ")
        .trim();
      readOnly = dialect.doesStatementSetReadOnly(cleanStatement) ?? readOnly;
    }

    return readOnly;
  }

  static doesSetAutoCommit(statements: string[], dialect: DatabaseDialect): boolean | undefined {
    let autoCommit = undefined;
    for (const statement of statements) {
      const cleanStatement = statement
        .toLowerCase()
        .replaceAll(/\s*\/\*(.*?)\*\/\s*/gi, " ")
        .trim();
      autoCommit = dialect.doesStatementSetAutoCommit(cleanStatement) ?? autoCommit;
    }

    return autoCommit;
  }

  static doesSetCatalog(statements: string[], dialect: DatabaseDialect): string | undefined {
    let catalog = undefined;
    for (const statement of statements) {
      const cleanStatement = statement
        .toLowerCase()
        .replaceAll(/\s*\/\*(.*?)\*\/\s*/gi, " ")
        .trim();
      catalog = dialect.doesStatementSetCatalog(cleanStatement) ?? catalog;
    }

    return catalog;
  }

  static doesSetSchema(statements: string[], dialect: DatabaseDialect): string | undefined {
    let schema = undefined;
    for (const statement of statements) {
      const cleanStatement = statement
        .toLowerCase()
        .replaceAll(/\s*\/\*(.*?)\*\/\s*/gi, " ")
        .trim();
      schema = dialect.doesStatementSetSchema(cleanStatement) ?? schema;
    }

    return schema;
  }

  static doesSetTransactionIsolation(statements: string[], dialect: DatabaseDialect): TransactionIsolationLevel | undefined {
    let transactionIsolation = undefined;
    for (const statement of statements) {
      const cleanStatement = statement
        .toLowerCase()
        .replaceAll(/\s*\/\*(.*?)\*\/\s*/gi, " ")
        .trim();
      transactionIsolation = dialect.doesStatementSetTransactionIsolation(cleanStatement) ?? transactionIsolation;
    }

    return transactionIsolation;
  }

  static getFirstSqlStatement(sql: string) {
    const statements = SqlMethodUtils.parseMultiStatementQueries(sql);
    if (statements.length === 0) {
      return sql;
    }

    const statement = statements[0];
    return statement
      .toLowerCase()
      .replaceAll(/\s*\/\*(.*?)\*\/\s*/gi, " ")
      .trim();
  }

  static parseMultiStatementQueries(sql: string): string[] {
    if (!sql) {
      return [];
    }

    const query = sql.replaceAll(/\s+/gi, " ");
    if (!query.trim()) {
      return [];
    }

    return SqlMethodUtils.splitOnStatementSeparators(sql);
  }

  /**
   * Splits a query on the semicolons that separate statements. A semicolon
   * inside a quoted string, a quoted identifier or a comment is part of that
   * token, not a separator: `INSERT INTO t VALUES ('a;commit')` is one
   * statement, and a comment such as `/* note; commit *\/` must not hide the
   * statement that follows it from the transaction checks.
   */
  static splitOnStatementSeparators(sql: string): string[] {
    const statements: string[] = [];
    let current = "";
    let quote: string | null = null;
    let escaped = false;
    let lineComment = false;
    let blockComment = false;

    for (let i = 0; i < sql.length; i++) {
      const char = sql[i];
      const next = i + 1 < sql.length ? sql[i + 1] : "";

      if (lineComment) {
        current += char;
        if (char === "\n") {
          lineComment = false;
        }
        continue;
      }
      if (blockComment) {
        current += char;
        if (char === "*" && next === "/") {
          current += next;
          i++;
          blockComment = false;
        }
        continue;
      }
      if (quote !== null) {
        current += char;
        if (escaped) {
          escaped = false;
          continue;
        }
        if (char === "\\") {
          escaped = true;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }

      if (char === "'" || char === '"' || char === "`") {
        quote = char;
        current += char;
      } else if (char === "-" && next === "-") {
        lineComment = true;
        current += char + next;
        i++;
      } else if (char === "#") {
        lineComment = true;
        current += char;
      } else if (char === "/" && next === "*") {
        blockComment = true;
        current += char + next;
        i++;
      } else if (char === ";") {
        statements.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    statements.push(current);
    return statements;
  }

  static parseMethodArgs(methodArgs: any, driverDialect: DriverDialect) {
    // MethodArgs may be an array, where the first element could be either a string, a MySQL2 Query Object, or a Node-Postgres config object.
    if (!methodArgs) {
      return methodArgs;
    }
    if (!Array.isArray(methodArgs)) {
      return driverDialect.getQueryFromMethodArg(methodArgs);
    }

    const statement = methodArgs[0];
    return driverDialect.getQueryFromMethodArg(statement);
  }
}
