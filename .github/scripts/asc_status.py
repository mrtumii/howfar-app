# Prints App Store review + TestFlight status for ng.howfar.app. No secrets or personal data printed.
import os, time, json, urllib.request, urllib.error, jwt
key = open(os.environ['KEY_PATH']).read()
tok = jwt.encode({'iss': os.environ['ASC_ISSUER_ID'], 'iat': int(time.time()), 'exp': int(time.time()) + 600, 'aud': 'appstoreconnect-v1'},
                 key, algorithm='ES256', headers={'kid': os.environ['ASC_KEY_ID'], 'typ': 'JWT'})
def get(path):
    req = urllib.request.Request('https://api.appstoreconnect.apple.com' + path, headers={'Authorization': 'Bearer ' + tok})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.load(r)
    except urllib.error.HTTPError as e: return e.code, {'error': e.read().decode()[:400]}
s, d = get('/v1/apps?filter[bundleId]=ng.howfar.app')
app = d['data'][0]; aid = app['id']; print('APP', aid, app['attributes'].get('name'))
s, d = get(f'/v1/apps/{aid}/appStoreVersions?limit=5')
for v in d.get('data', []): a = v['attributes']; print('VERSION', a.get('versionString'), 'appStoreState=', a.get('appStoreState'), 'appVersionState=', a.get('appVersionState'), 'created=', a.get('createdDate'))
s, d = get(f'/v1/reviewSubmissions?filter[app]={aid}&limit=5')
for r in d.get('data', []): a = r['attributes']; print('REVIEW_SUBMISSION', a.get('state'), 'submitted=', a.get('submittedDate'), 'platform=', a.get('platform'))
if s != 200: print('reviewSubmissions', s, d.get('error'))
s, d = get(f'/v1/builds?filter[app]={aid}&sort=-uploadedDate&limit=5&include=buildBetaDetail')
inc = {i['id']: i['attributes'] for i in d.get('included', [])}
for b in d.get('data', []):
    a = b['attributes']; bd = inc.get((b['relationships'].get('buildBetaDetail', {}).get('data') or {}).get('id'), {})
    print('BUILD', a.get('version'), 'processing=', a.get('processingState'), 'expired=', a.get('expired'), 'uploaded=', a.get('uploadedDate'),
          'internalBeta=', bd.get('internalBuildState'), 'externalBeta=', bd.get('externalBuildState'), 'usesNonExemptEncryption=', {True: 'YES', False: 'NO (declared, no export questions)', None: 'NOT DECLARED'}.get(a.get('usesNonExemptEncryption'), a.get('usesNonExemptEncryption')))
s, d = get(f'/v1/apps/{aid}/betaGroups')
for g in d.get('data', []):
    a = g['attributes']; s2, t = get(f"/v1/betaGroups/{g['id']}/betaTesters?limit=50")
    print('BETA_GROUP', a.get('name'), 'internal=', a.get('isInternalGroup'), 'testers=', len(t.get('data', [])), 'publicLinkEnabled=', a.get('publicLinkEnabled'))
s, d = get(f'/v1/apps/{aid}/betaAppReviewDetail'); print('BETA_REVIEW_DETAIL', s, {k: bool(v) for k, v in (d.get('data', {}).get('attributes') or {}).items()})
