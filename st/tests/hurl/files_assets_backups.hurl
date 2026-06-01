# files_assets_backups.hurl — files + assets + backups
# Independent cluster.
# files/upload uses base64 JSON (no multipart needed), so we can test it fully.
# assets/download requires an external URL; tested negatively only.
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/files_assets_backups.hurl

# ============ Files: sanitize-filename ============
POST {{base}}/api/files/sanitize-filename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"fileName": "hello/world:test?.txt"}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.fileName" isString

# ============ NEGATIVE: sanitize-filename with no fileName (body has empty string) ============
POST {{base}}/api/files/sanitize-filename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"fileName": ""}
HTTP 400

# ============ Files: upload (base64 JSON, no multipart needed) ============
POST {{base}}/api/files/upload
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-file-hurl.txt", "data": "aGVsbG8gd29ybGQ="}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.path" isString
[Captures]
uploaded_file_path: jsonpath "$.path"

# ============ NEGATIVE: files upload with missing name ============
POST {{base}}/api/files/upload
x-csrf-token: {{csrf}}
Content-Type: application/json
{"data": "aGVsbG8="}
HTTP 400

# ============ Files: verify file existence ============
POST {{base}}/api/files/verify
x-csrf-token: {{csrf}}
Content-Type: application/json
{"urls": ["{{uploaded_file_path}}"]}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ NEGATIVE: files verify without urls array ============
POST {{base}}/api/files/verify
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Files: delete the uploaded file (cleanup) ============
POST {{base}}/api/files/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"path": "{{uploaded_file_path}}"}
HTTP 200

# ============ NEGATIVE: files delete with no path ============
POST {{base}}/api/files/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Assets: list installed assets ============
POST {{base}}/api/assets/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ NEGATIVE: assets download with no url ============
POST {{base}}/api/assets/download
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: assets delete with no url ============
POST {{base}}/api/assets/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 404

# ============ Backups: list chat backups ============
POST {{base}}/api/backups/chat/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ NEGATIVE: backups download nonexistent file ============
POST {{base}}/api/backups/chat/download
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "nonexistent-backup-zz.jsonl"}
HTTP *
[Asserts]
status != 200

# ============ NEGATIVE: backups delete nonexistent file ============
POST {{base}}/api/backups/chat/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "nonexistent-backup-zz.jsonl"}
HTTP *
[Asserts]
status != 200
