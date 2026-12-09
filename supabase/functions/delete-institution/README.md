# Institution Recycle Bin scheduler

The migration registers `katralix-institution-recycle-purge` every 15 minutes with `active = false`. The automated purge RPC also checks this flag. Manual Super Admin deletion does not depend on the job.

Use the approved environment only. Generate a random 32-byte token encoded as 64 lowercase hex characters. Set the same value through protected secret-entry controls in Supabase Vault (`katralix_recycle_worker_token`) and Edge Function secrets (`KATRALIX_RECYCLE_WORKER_TOKEN`). Never place the value in SQL history, migration files, Git, URLs, or logs.

Set the environment's HTTPS function URL in `v3_security.institution_recycle_worker.endpoint`. Deploy only `delete-institution` with gateway JWT verification off so Cron can call it. Browser requests still require Supabase Auth and a live Super Admin role. The scheduled route requires the token at both Edge and database boundaries.

Keep the production job inactive until disposable-institution verification and release approval. For verification, use an isolated environment and confirm that an institution just before expiry is retained, a fixture at or after expiry is purged, a restored fixture is retained, and an institution with an active examination is retained. Return the isolated job to inactive after testing. Check that the production job is inactive after migration before setting release configuration. After approved activation, inspect Cron results without selecting Vault values or HTTP request headers.
