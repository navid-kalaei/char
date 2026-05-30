# themes.hurl — UI themes + content import
# Independent cluster.
# Lifecycle: themes/save → themes/delete
# Also tests /api/content/ importURL/importUUID (route existence via NEGATIVE only)
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/themes.hurl

# ============ Themes: save ============
POST {{base}}/api/themes/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-theme-hurl", "data": {"bg": "#000000", "fg": "#ffffff"}}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: themes save with missing name ============
POST {{base}}/api/themes/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"data": {}}
HTTP *
[Asserts]
status != 200

# ============ Themes: delete (cleanup) ============
POST {{base}}/api/themes/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-theme-hurl"}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: themes delete with missing name ============
POST {{base}}/api/themes/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP *
[Asserts]
status != 200

# ============ NEGATIVE: importURL with missing url → 400 (route existence check) ============
# Note: unsupported host → 404; whitelisted hosts require external network access
POST {{base}}/api/content/importURL
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ NEGATIVE: importUUID with missing uuid → 400 (route existence check) ============
POST {{base}}/api/content/importUUID
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
