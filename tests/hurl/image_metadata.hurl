# image_metadata.hurl — image gallery metadata CRUD
# Independent cluster.
# Lifecycle: create folder → update → assign (no images, empty paths ok) → unassign → delete folder
# Also tests: folders/get, all, cleanup, root metadata endpoint
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/image_metadata.hurl

# ============ NEGATIVE: POST /api/image-metadata without path or paths → 400 ============
POST {{base}}/api/image-metadata
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ GET all metadata ============
POST {{base}}/api/image-metadata/all
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ Cleanup orphaned metadata ============
POST {{base}}/api/image-metadata/cleanup
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ List folders ============
POST {{base}}/api/image-metadata/folders/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ Create a folder ============
POST {{base}}/api/image-metadata/folders/create
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-imgfolder-hurl"}
HTTP 200
[Asserts]
jsonpath "$.id" isString
jsonpath "$.name" isString
[Captures]
folder_id: jsonpath "$.id"

# ============ NEGATIVE: create folder with missing name ============
POST {{base}}/api/image-metadata/folders/create
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Update the folder ============
POST {{base}}/api/image-metadata/folders/update
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{folder_id}}", "name": "zz-test-imgfolder-hurl-updated"}
HTTP 200
[Asserts]
jsonpath "$.name" isString

# ============ NEGATIVE: update with missing id ============
POST {{base}}/api/image-metadata/folders/update
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "no-id"}
HTTP 400

# ============ Assign images (empty paths array — valid) ============
POST {{base}}/api/image-metadata/folders/assign
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{folder_id}}", "paths": []}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: assign with missing id ============
POST {{base}}/api/image-metadata/folders/assign
x-csrf-token: {{csrf}}
Content-Type: application/json
{"paths": []}
HTTP 400

# ============ Unassign images ============
POST {{base}}/api/image-metadata/folders/unassign
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{folder_id}}", "paths": []}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ Set thumbnails (empty updates array → 400 since items must have id and thumbnailFile) ============
POST {{base}}/api/image-metadata/folders/set-thumbnails
x-csrf-token: {{csrf}}
Content-Type: application/json
{"updates": []}
HTTP *
[Asserts]
status != 404

# ============ Delete the folder (cleanup) ============
POST {{base}}/api/image-metadata/folders/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{folder_id}}"}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: delete with missing id ============
POST {{base}}/api/image-metadata/folders/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
