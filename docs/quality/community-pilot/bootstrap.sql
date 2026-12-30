-- Only for a new, isolated pilot database. Keep statement logs disabled.
\set ON_ERROR_STOP on
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
SET log_duration = off;
SET log_min_duration_statement = -1;
SET log_min_duration_sample = -1;
\getenv pilot_password SONAR_JDBC_PASSWORD
CREATE ROLE sonar LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'pilot_password';
REVOKE ALL ON DATABASE sonar FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE sonar TO sonar;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO sonar;
