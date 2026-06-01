# groups_and_groupchats.hurl — groups + chats/group/*
# Dependent cluster: group chat operations need the group to exist
# Lifecycle: create group → save group chat → use → delete group (cascades chats)
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/groups_and_groupchats.hurl

# ============ List all groups (may be empty) ============
POST {{base}}/api/groups/all
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 200
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$" isCollection

# ============ Create test group ============
POST {{base}}/api/groups/create
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-group-hurl", "members": [], "allow_self_responses": false, "activation_strategy": 0}
HTTP 200
[Asserts]
jsonpath "$.id" isString
jsonpath "$.name" isString
[Captures]
group_id: jsonpath "$.id"
group_chat_id: jsonpath "$.chat_id"

# ============ NEGATIVE: create with no body fields (still works with defaults) ============
POST {{base}}/api/groups/create
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "zz-test-group-hurl-extra"}
HTTP 200
[Captures]
extra_group_id: jsonpath "$.id"

# ============ Edit the group ============
POST {{base}}/api/groups/edit
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{group_id}}", "name": "zz-test-group-hurl-edited", "members": [], "allow_self_responses": false, "activation_strategy": 0, "chats": ["{{group_chat_id}}"]}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: edit with missing id ============
POST {{base}}/api/groups/edit
x-csrf-token: {{csrf}}
Content-Type: application/json
{"name": "no-id"}
HTTP 400

# ============ Save a group chat ============
POST {{base}}/api/chats/group/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{group_chat_id}}", "chat": [{"is_user": true, "mes": "Group chat hurl test", "name": "User"}], "force": true}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ NEGATIVE: group/save with non-array chat ============
POST {{base}}/api/chats/group/save
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{group_chat_id}}", "chat": "not an array"}
HTTP 400

# ============ Get the group chat ============
POST {{base}}/api/chats/group/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{group_chat_id}}"}
HTTP 200
[Asserts]
jsonpath "$" isCollection

# ============ NEGATIVE: group/get with missing id ============
POST {{base}}/api/chats/group/get
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Group chat info ============
POST {{base}}/api/chats/group/info
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{group_chat_id}}"}
HTTP 200

# ============ Chat rename (group chat) ============
POST {{base}}/api/chats/rename
x-csrf-token: {{csrf}}
Content-Type: application/json
{"is_group": true, "original_file": "{{group_chat_id}}.jsonl", "renamed_file": "{{group_chat_id}}-renamed.jsonl"}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean
[Captures]
renamed_group_chat_file: jsonpath "$.sanitizedFileName"

# ============ Delete the extra group (cleanup) ============
POST {{base}}/api/groups/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{extra_group_id}}"}
HTTP 200
[Asserts]
jsonpath "$.ok" isBoolean

# ============ Delete the group chat explicitly (cleanup) ============
POST {{base}}/api/chats/group/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{renamed_group_chat_file}}"}
HTTP 200

# ============ NEGATIVE: group/delete with missing id ============
POST {{base}}/api/groups/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Delete the main group (cleanup) ============
POST {{base}}/api/groups/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"id": "{{group_id}}"}
HTTP 200
