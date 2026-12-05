# Checks the App Store Connect API key without printing any secret: status codes, counts and true/false only.
import os, time, json, urllib.request, urllib.error, jwt
key = open(os.environ['KEY_PATH']).read()
tok = jwt.encode({'iss': os.environ['ASC_ISSUER_ID'], 'iat': int(time.time()), 'exp': int(time.time()) + 600, 'aud': 'appstoreconnect-v1'},
                 key, algorithm='ES256', headers={'kid': os.environ['ASC_KEY_ID'], 'typ': 'JWT'})
def get(path):
    req = urllib.request.Request('https://api.appstoreconnect.apple.com' + path, headers={'Authorization': 'Bearer ' + tok})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        body = e.read().decode()[:300]; return e.code, {'error': body}
s, d = get('/v1/apps?filter[bundleId]=ng.howfar.app')
print('apps call:', s, 'apps found:', len(d.get('data', [])) if s == 200 else d.get('error', ''))
s, d = get('/v1/bundleIds?filter[identifier]=ng.howfar.app')
if s == 200:
    ids = d.get('data', [])
    print('bundle ids found:', len(ids))
    for b in ids: print('bundle seedId matches APPLE_TEAM_ID:', b['attributes'].get('seedId') == os.environ['APPLE_TEAM_ID'], 'platform:', b['attributes'].get('platform'))
else: print('bundleIds call:', s, d.get('error', ''))
s, d = get('/v1/certificates?limit=5')
print('certificates call:', s, 'count:', len(d.get('data', [])) if s == 200 else d.get('error', ''))
