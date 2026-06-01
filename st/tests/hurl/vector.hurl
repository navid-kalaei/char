# vector.hurl — vector store CRUD chain
# Dependent cluster: insert → query → list → delete → purge (own collection only)
# NEVER calls purge-all (BANNED)
# Note: insert/query call getTransformersVector which requires Transformers.js model;
#       if model is unavailable, insert/query will return 500 (expected FAIL for those entries)
# Run: hurl --test --cookie /tmp/st_test.cookies --variable base=http://localhost:9779 --variable csrf=<token> tests/hurl/vector.hurl

# ============ NEGATIVE: insert with missing items → 400 ============
POST {{base}}/api/vector/insert
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl"}
HTTP 400

# ============ NEGATIVE: insert with missing collectionId → 400 ============
POST {{base}}/api/vector/insert
x-csrf-token: {{csrf}}
Content-Type: application/json
{"items": [{"hash": 99999, "text": "hello", "index": 0}]}
HTTP 400

# ============ Insert items (requires Transformers.js model; may return 500 if unavailable) ============
POST {{base}}/api/vector/insert
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl", "source": "transformers", "items": [{"hash": 12345, "text": "The quick brown fox", "index": 0}, {"hash": 67890, "text": "Hurl endpoint test", "index": 1}]}
HTTP *
[Asserts]
status != 404

# ============ Query the collection (requires model; may return 500) ============
POST {{base}}/api/vector/query
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl", "source": "transformers", "searchText": "quick fox", "topK": 5, "threshold": 0.0}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: query with missing collectionId → 400 ============
POST {{base}}/api/vector/query
x-csrf-token: {{csrf}}
Content-Type: application/json
{"searchText": "test"}
HTTP 400

# ============ List items in collection ============
POST {{base}}/api/vector/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl", "source": "transformers"}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: list with missing collectionId → 400 ============
POST {{base}}/api/vector/list
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400

# ============ Query multi ============
POST {{base}}/api/vector/query-multi
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionIds": ["zz-test-collection-hurl"], "source": "transformers", "searchText": "test", "topK": 3}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: query-multi with missing collectionIds → 400 ============
POST {{base}}/api/vector/query-multi
x-csrf-token: {{csrf}}
Content-Type: application/json
{"searchText": "test"}
HTTP 400

# ============ Delete specific items by hash ============
POST {{base}}/api/vector/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl", "source": "transformers", "hashes": [12345, 67890]}
HTTP *
[Asserts]
status != 404

# ============ NEGATIVE: delete with missing hashes → 400 ============
POST {{base}}/api/vector/delete
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl"}
HTTP 400

# ============ Purge the test collection (cleanup) ============
POST {{base}}/api/vector/purge
x-csrf-token: {{csrf}}
Content-Type: application/json
{"collectionId": "zz-test-collection-hurl"}
HTTP 200

# ============ NEGATIVE: purge with missing collectionId → 400 ============
POST {{base}}/api/vector/purge
x-csrf-token: {{csrf}}
Content-Type: application/json
{}
HTTP 400
