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

import { SqlMethodUtils } from "../../common/lib/utils/sql_method_utils";
import { MySQLDatabaseDialect } from "../../mysql/lib/dialect/mysql_database_dialect";
import { PgDatabaseDialect } from "../../pg/lib/dialect/pg_database_dialect";
import { TransactionIsolationLevel } from "../../common/lib";
import { NodePostgresDriverDialect } from "../../pg/lib/dialect/node_postgres_driver_dialect";
import { MySQL2DriverDialect } from "../../mysql/lib/dialect/mysql2_driver_dialect";

describe("test sql method utils", () => {
  it.each([
    ["  bEgIn ; ", true],
    ["START TRANSACTION", true],
    ["START /* COMMENT */ TRANSACTION; SELECT 1;", true],
    ["START/* COMMENT */TRANSACTION;", true],
    ["START      /* COMMENT */    TRANSACTION;", true],
    ["START   /*COMMENT*/TRANSACTION;", true],
    ["/*COMMENT*/START   /*COMMENT*/TRANSACTION;", true],
    [" /*COMMENT*/ START   /*COMMENT*/TRANSACTION;", true],
    [" /*COMMENT*/ begin", true],
    ["commit", false],
    [" select 1", false],
    [" INSERT INTO test_table VALUES (1) ; ", false],
    [" set autocommit = 1 ", false],
    ["CREATE DATABASE fooBar", false]
  ])("test open transaction", (sql: string, expectedResult: boolean) => {
    expect(SqlMethodUtils.doesOpenTransaction(sql)).toBe(expectedResult);
  });

  it.each([
    ["rollback", true],
    ["commit", true],
    ["end", true],
    ["abort", true],
    ["select 1", false]
  ])("test close transaction", (sql: string, expectedResult: boolean) => {
    expect(SqlMethodUtils.doesCloseTransaction(sql)).toBe(expectedResult);
  });

  it.each([
    [[" select 1 "], undefined, "mysql"],
    [[" select /* COMMENT */ 1 "], undefined, "mysql"],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined, "mysql"],
    [[" set session transaction read only "], true, "mysql"],
    [[" set session transaction read /* COMMENT */ only "], true, "mysql"],
    [[" /* COMMENT */ set session transaction read /* COMMENT */ only "], true, "mysql"],
    [[" set session transaction read write "], false, "mysql"],
    [[" /* COMMENT */ set session transaction /* COMMENT */ read write "], false, "mysql"],
    [[" set session transaction /* COMMENT */ read write "], false, "mysql"],
    [[" set session transaction read only;", " set session transaction read write"], false, "mysql"],
    [[" set session transaction read only;", " select 1"], true, "mysql"],
    [[" set session  /* COMMENT */transaction read only/* COMMENT */;", " select 1"], true, "mysql"],
    [[" select 1;", " set session transaction read only; "], true, "mysql"],
    [[" set session transaction read only;", " set session transaction read write; "], false, "mysql"],
    [[" set session transaction read write;", " set session transaction read only; "], true, "mysql"],
    [[" set session transaction read write;", " select 1"], false, "mysql"],
    [[" select 1;", " set session transaction read write;", " select 1"], false, "mysql"],
    [[" select 1 "], undefined, "pg"],
    [[" select /* COMMENT */ 1 "], undefined, "pg"],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined, "pg"],
    [[" set session characteristics as transaction read only"], true, "pg"],
    [[" set session characteristics as transaction read /* COMMENT */ only "], true, "pg"],
    [[" /* COMMENT */ set session characteristics as transaction read /* COMMENT */ only "], true, "pg"],
    [[" set session characteristics as transaction read write "], false, "pg"],
    [[" /* COMMENT */ set session characteristics as transaction /* COMMENT */ read write "], false, "pg"],
    [[" set session characteristics as transaction /* COMMENT */ read write "], false, "pg"],
    [[" set session characteristics as transaction read only;", " set session characteristics as transaction read write"], false, "pg"],
    [[" set session characteristics as transaction read only;", " select 1"], true, "pg"],
    [[" set session characteristics as  /* COMMENT */transaction read only/* COMMENT */;", " select 1"], true, "pg"],
    [[" select 1;", " set session characteristics as transaction read only; "], true, "pg"],
    [[" set session characteristics as transaction read write;", " set session characteristics as transaction read only; "], true, "pg"],
    [[" set session characteristics as transaction read only;", " set session characteristics as transaction read write; "], false, "pg"],
    [[" set session characteristics as transaction read write;", " select 1"], false, "pg"],
    [[" select 1;", " set session characteristics as transaction read write;", " select 1"], false, "pg"]
  ])("test read only", (sql: string[], expectedResult: boolean | undefined, dialect: string) => {
    switch (dialect) {
      case "mysql":
        expect(SqlMethodUtils.doesSetReadOnly(sql, new MySQLDatabaseDialect())).toBe(expectedResult);
        break;
      case "pg":
        expect(SqlMethodUtils.doesSetReadOnly(sql, new PgDatabaseDialect())).toBe(expectedResult);
        break;
    }
  });

  it.each([
    [[" select 1 "], undefined],
    [[" select /* COMMENT */ 1 "], undefined],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined],
    [[" set autocommit = 1 "], true],
    [[" set autocommit = 0 "], false],
    [[" set autocommit=1 "], true],
    [[" set autocommit=0 "], false],
    [[" set autocommit=/* COMMENT */0 "], false],
    [[" set autocommit=1 ", " set autocommit=0 "], false],
    [[" set autocommit=0 ", " set autocommit=1 "], true]
  ])("test autoCommit", (sql: string[], expectedResult: boolean | undefined) => {
    expect(SqlMethodUtils.doesSetAutoCommit(sql, new MySQLDatabaseDialect())).toBe(expectedResult);
  });

  it.each([
    [[" select 1 "], undefined],
    [[" select /* COMMENT */ 1 "], undefined],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined],
    [[" set search_path to path "], "path"],
    [[" set search_path/* COMMENT */ to path "], "path"],
    [[" set search_path to path1 ", " set search_path to path2 "], "path2"]
  ])("test schema", (sql: string[], expectedResult: string | undefined) => {
    expect(SqlMethodUtils.doesSetSchema(sql, new PgDatabaseDialect())).toBe(expectedResult);
  });

  it.each([
    [[" select 1 "], undefined],
    [[" select /* COMMENT */ 1 "], undefined],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined],
    [[" use dbName "], "dbname"],
    [[" use/* COMMENT use dbName3*/ dbName "], "dbname"],
    [[" use dbName1 ", " use dbName2 "], "dbname2"],
    [[" select * from user", " select /* use dbName */ * from user "], undefined],
    [[" use dbName; select 1"], "dbname"]
  ])("test catalog", (sql: string[], expectedResult: string | undefined) => {
    expect(SqlMethodUtils.doesSetCatalog(sql, new MySQLDatabaseDialect())).toBe(expectedResult);
  });

  it.each([
    [[" select 1 "], undefined, "mysql"],
    [[" select /* COMMENT */ 1 "], undefined, "mysql"],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined, "mysql"],
    [[" set session transaction isolation level read uncommitted "], TransactionIsolationLevel.TRANSACTION_READ_UNCOMMITTED, "mysql"],
    [[" set session transaction isolation level read committed "], TransactionIsolationLevel.TRANSACTION_READ_COMMITTED, "mysql"],
    [[" set session transaction isolation level repeatable read "], TransactionIsolationLevel.TRANSACTION_REPEATABLE_READ, "mysql"],
    [[" set session transaction isolation level serializable "], TransactionIsolationLevel.TRANSACTION_SERIALIZABLE, "mysql"],
    [
      [" set session transaction isolation level serializable ", " set session transaction isolation level repeatable read "],
      TransactionIsolationLevel.TRANSACTION_REPEATABLE_READ,
      "mysql"
    ],
    [
      [
        " set session transaction /* COMMENT */isolation level read uncommitted ",
        "select 1",
        " set session transaction /* COMMENT */ isolation level read committed "
      ],
      TransactionIsolationLevel.TRANSACTION_READ_COMMITTED,
      "mysql"
    ],
    [[" select 1 "], undefined, "pg"],
    [[" select /* COMMENT */ 1 "], undefined, "pg"],
    [[" /* COMMENT */ select /* COMMENT */ 1 "], undefined, "mysql"],
    [[" set session characteristics as transaction isolation level read uncommitted "], TransactionIsolationLevel.TRANSACTION_READ_UNCOMMITTED, "pg"],
    [[" set session characteristics as transaction isolation level read committed "], TransactionIsolationLevel.TRANSACTION_READ_COMMITTED, "pg"],
    [[" set session characteristics as transaction isolation level repeatable read "], TransactionIsolationLevel.TRANSACTION_REPEATABLE_READ, "pg"],
    [[" set session characteristics as transaction isolation level serializable "], TransactionIsolationLevel.TRANSACTION_SERIALIZABLE, "pg"],
    [
      [
        " set session characteristics as transaction isolation level serializable ",
        " set session characteristics as transaction isolation level repeatable read "
      ],
      TransactionIsolationLevel.TRANSACTION_REPEATABLE_READ,
      "pg"
    ],
    [
      [
        " set session characteristics as transaction /* COMMENT */isolation level read uncommitted ",
        "select 1",
        " set session characteristics as transaction /* COMMENT */ isolation level read committed "
      ],
      TransactionIsolationLevel.TRANSACTION_READ_COMMITTED,
      "pg"
    ]
  ])("test catalog", (sql: string[], expectedResult: TransactionIsolationLevel | undefined, dialect: string) => {
    switch (dialect) {
      case "mysql":
        expect(SqlMethodUtils.doesSetTransactionIsolation(sql, new MySQLDatabaseDialect())).toBe(expectedResult);
        break;
      case "pg":
        expect(SqlMethodUtils.doesSetTransactionIsolation(sql, new PgDatabaseDialect())).toBe(expectedResult);
        break;
    }
  });

  it.each([
    [null, null],
    ["select 1", "select 1"],
    ["select now()", "select now()"],
    [["select $1::text as name", ["test"]], "select $1::text as name"],
    [
      [
        "SELECT $1",
        [1],
        function (_, res) {
          console.log(res.rows[0].name);
        }
      ],
      "SELECT $1"
    ]
  ])("test parse PG method args", (methodArgs: any, expectedResult: string) => {
    expect(SqlMethodUtils.parseMethodArgs(methodArgs, new NodePostgresDriverDialect())).toBe(expectedResult);
  });

  it.each([
    [null, null],
    ["select foo from bar", "select foo from bar"],
    ["select now()", "select now()"],
    [["select ?+? as sum", [2, 2]], "select ?+? as sum"],
    [
      [
        "select :x + :x as z",
        { x: 1 },
        (err, rows) => {
          // query select 1 + 1 as z
        }
      ],
      "select :x + :x as z"
    ]
  ])("test parse MySQL method args", (methodArgs: any, expectedResult: string) => {
    expect(SqlMethodUtils.parseMethodArgs(methodArgs, new MySQL2DriverDialect())).toBe(expectedResult);
  });
});

describe("test statement separators inside quotes and comments", () => {
  it.each([
    ["select 'a;b'", ["select 'a;b'"]],
    ['select "a;b"', ['select "a;b"']],
    ["select `a;b`", ["select `a;b`"]],
    ["select 'it''s; fine'", ["select 'it''s; fine'"]],
    ["select 1 /* a; b */", ["select 1 /* a; b */"]],
    ["select 1 -- a; b", ["select 1 -- a; b"]],
    ["begin; select 1; commit", ["begin", " select 1", " commit"]],
    ["select 1; select 'a;b'", ["select 1", " select 'a;b'"]]
  ])("keeps %s together", (sql: string, expected: string[]) => {
    expect(SqlMethodUtils.parseMultiStatementQueries(sql)).toEqual(expected);
  });

  it("does not let a comment hide the statement that follows it", () => {
    expect(SqlMethodUtils.doesCloseTransaction("/* a;b */ commit")).toBe(true);
    expect(SqlMethodUtils.doesOpenTransaction("/* a;b */ begin")).toBe(true);
    expect(SqlMethodUtils.doesCloseTransaction("select 1 /* a; b */")).toBe(false);
  });
});
