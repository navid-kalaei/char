# images_backgrounds_avatars.hurl — images + backgrounds + avatars (no upload)
# Independent cluster. Upload endpoints (require multipart) are tested via NEGATIVE cases only.
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/images_backgrounds_avatars.hurl

# ============ Images: list folders ============
POST {{base}}/api/images/folders
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
jsonpath "$" isCollection

# ============ Images: list images in a folder (auto-creates folder) ============
POST {{base}}/api/images/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{"folder": "zz-test-folder-hurl"}
HTTP 200
[Asserts]
jsonpath "$" isCollection

# ============ NEGATIVE: images list without folder specified ============
POST {{base}}/api/images/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: images delete without path ============
POST {{base}}/api/images/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: images delete with path outside user images dir ============
POST {{base}}/api/images/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"path": "../../etc/passwd"}
HTTP 400

# ============ Backgrounds: list all ============
POST {{base}}/api/backgrounds/all
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.images" isCollection

# ============ Backgrounds: list folders ============
POST {{base}}/api/backgrounds/folders
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ NEGATIVE: backgrounds delete with nonexistent bg file ============
POST {{base}}/api/backgrounds/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"bg": "nonexistent-bg-zz.jpg"}
HTTP 400

# ============ NEGATIVE: backgrounds rename with nonexistent source ============
POST {{base}}/api/backgrounds/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"old_bg": "nonexistent-bg-zz.jpg", "new_bg": "renamed-bg-zz.jpg"}
HTTP 400

# ============ Avatars: list ============
POST {{base}}/api/avatars/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
jsonpath "$" isCollection

# ============ NEGATIVE: avatars delete with nonexistent avatar ============
POST {{base}}/api/avatars/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar": "nonexistent-avatar-zz.png"}
HTTP 404
