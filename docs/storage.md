# Downloaded results

Completed runs are checked every 30 seconds when storage.auto_download is enabled. Results → Synchroniser retries manually. Text deliverables are saved as Markdown. SQLite tracks names and sizes. Actual files use generated identifiers under the execution directory. Downloads are attachments. ZIP archives are never unpacked by Studio.

## Optional file export service

The companion service in scripts/export_results.py is an additional contract, not a built-in Hermes endpoint. On the remote host, have a trusted job deposit a finished ZIP named `<remote_run_id>.zip` in a dedicated export directory. Use unique run IDs across profiles. Never point it at a projects directory or a home directory.

Set STUDIO_EXPORT_ROOT to that directory and STUDIO_EXPORT_TOKEN to an independent random secret of at least 32 characters. Install requirements.lock and run `uvicorn scripts.export_results:app --host 127.0.0.1 --port 9020` behind a restricted HTTPS proxy. Give this process read-only access. Configure hermes.export_url and hermes.export_token in Studio. The service accepts authenticated GET requests to /runs/{remote_run_id}/results.zip. Leave export_url empty for text-only installations.

Default limits are 100 MiB per file and 500 MiB per execution. Ensure the temporary filesystem can accommodate ZIP downloads. Storage retention is independent of execution history.
