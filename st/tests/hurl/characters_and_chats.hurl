# characters_and_chats.hurl — characters + chats + sprites + stats
# Dependent cluster: chat paths are keyed by character avatar_url; character/delete cascades chats
# Lifecycle: create char → exercise char+chat → rename char → cleanup
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/characters_and_chats.hurl

# ============ NEGATIVE: create without ch_name → 500 (server has no input guard; bug) ============
POST {{base}}/api/characters/create
x-csrf-token: {{csrf}}
Content-Type: application/json
{"description": "no name here"}
HTTP 500

# ============ Create test character (predictable file_name) ============
POST {{base}}/api/characters/create
x-csrf-token: {{csrf}}
Content-Type: application/json
{"ch_name": "zz-test-char-hurl", "file_name": "zz-test-char-hurl", "description": "Hurl test character", "personality": "Friendly", "scenario": "Testing", "first_mes": "Hello!", "mes_example": ""}
HTTP 200
[Captures]
char_avatar: body

# ============ List all characters ============
POST {{base}}/api/characters/all
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ Get the test character ============
POST {{base}}/api/characters/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}"}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.name" isString

# ============ NEGATIVE: get with nonexistent avatar ============
POST {{base}}/api/characters/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "nonexistent_avatar_zz.png"}
HTTP 404

# ============ List chats for character ============
POST {{base}}/api/characters/chats
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}"}
HTTP 200

# ============ Stats get ============
POST {{base}}/api/stats/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200

# ============ Stats update ============
POST {{base}}/api/stats/update
x-csrf-token: {{csrf}}
Content-Type: application/json
{"zz-test-char-hurl": {"chat_size": 0, "date_last_chat": 0}}
HTTP 200

# ============ Stats recreate ============
POST {{base}}/api/stats/recreate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200

# ============ Sprites get (no sprites uploaded → empty array) ============
GET {{base}}/api/sprites/get?name=zz-test-char-hurl
x-csrf-token: {{csrf}}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ NEGATIVE: sprites delete with no spriteName ============
POST {{base}}/api/sprites/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-char-hurl"}
HTTP 400

# ============ Save a chat ============
POST {{base}}/api/chats/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "file_name": "zz-test-chat-hurl", "chat": [{"is_user": true, "mes": "Hello hurl test", "name": "User"}], "force": true}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: save with non-array chat ============
POST {{base}}/api/chats/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "file_name": "zz-test-chat-bad", "chat": "not an array"}
HTTP 400

# ============ Get the chat ============
POST {{base}}/api/chats/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "file_name": "zz-test-chat-hurl"}
HTTP 200
[Asserts]
jsonpath "$" isCollection

# ============ Search chats ============
POST {{base}}/api/chats/search
x-csrf-token: {{csrf}}
Content-Type: application/json
{"query": "Hello", "avatar_url": "{{char_avatar}}"}
HTTP 200

# ============ Recent chats ============
POST {{base}}/api/chats/recent
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
jsonpath "$" isCollection

# ============ Export chat (jsonl format) ============
POST {{base}}/api/chats/export
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "file": "zz-test-chat-hurl.jsonl", "format": "jsonl", "exportfilename": "export.jsonl", "is_group": false}
HTTP 200

# ============ Rename the chat ============
POST {{base}}/api/chats/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "original_file": "zz-test-chat-hurl.jsonl", "renamed_file": "zz-test-chat-hurl-renamed.jsonl"}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: rename with missing fields ============
POST {{base}}/api/chats/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}"}
HTTP 400

# ============ Edit character attribute ============
POST {{base}}/api/characters/edit-attribute
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "ch_name": "zz-test-char-hurl", "field": "description", "value": "Updated by hurl test"}
HTTP 200

# ============ NEGATIVE: edit-attribute with empty ch_name ============
POST {{base}}/api/characters/edit-attribute
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "ch_name": "", "field": "description", "value": "bad"}
HTTP 400

# ============ Duplicate the character ============
POST {{base}}/api/characters/duplicate
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}"}
HTTP 200
[Asserts]
jsonpath "$.path" isString
[Captures]
dup_avatar: jsonpath "$.path"

# ============ NEGATIVE: duplicate with missing avatar ============
POST {{base}}/api/characters/duplicate
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Export character (json format) ============
POST {{base}}/api/characters/export
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "format": "json"}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"

# ============ NEGATIVE: export with unsupported format ============
POST {{base}}/api/characters/export
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "format": "docx"}
HTTP 400

# ============ Rename character ============
POST {{base}}/api/characters/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar}}", "new_name": "zz-test-char-hurl-renamed"}
HTTP 200
[Asserts]
jsonpath "$.avatar" isString
[Captures]
char_avatar_renamed: jsonpath "$.avatar"

# ============ NEGATIVE: rename with missing new_name ============
POST {{base}}/api/characters/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar_renamed}}"}
HTTP 400

# ============ Delete the renamed chat (cleanup) ============
POST {{base}}/api/chats/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar_renamed}}", "chatfile": "zz-test-chat-hurl-renamed.jsonl"}
HTTP 200

# ============ Delete duplicate character (cleanup) ============
POST {{base}}/api/characters/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{dup_avatar}}", "delete_chats": false}
HTTP 200

# ============ Delete renamed character with chats (cleanup) ============
POST {{base}}/api/characters/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"avatar_url": "{{char_avatar_renamed}}", "delete_chats": true}
HTTP 200
