//! Tests of the whole server against PostgreSQL.
//!
//! Set LMCODE_TEST_DATABASE_URL to a role that may create databases and is
//! not a superuser. Each test uses its own database. Without the variable the
//! tests fail: a skipped security test must not look like a passing one.

mod access;
mod audit;
mod gateway;
mod identity;
mod knowledge;
mod library;
mod policy;
mod spending;
mod support;
mod tenancy;
