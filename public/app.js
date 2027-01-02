'use strict';
/* Cartel AI — interface, trois accès : Standard, Pro, Max. */
const GUEST_MODE = window.location.pathname === '/invite' || window.location.pathname === '/invite/';
const APP_VERSION = '2.4.0';
/* Anti-cache v15.1 : aucun service worker, aucun Cache Storage, toutes les
   requêtes en no-store. Si un onglet restauré (bfcache) ou revenu au premier
   plan exécute une ancienne version, il se recharge une fois vers la version
   servie, sauf brouillon ou génération en cours. Conversations, clés et
   session invité (localStorage/cookies) ne sont jamais effacées. */
async function purgeBrowserCaches() {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((r) => r.unregister().catch(() => false)));
    }
  } catch { /* aucun service worker : cas normal */ }
  try {
    if ('caches' in window && window.caches.keys) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
    }
  } catch { /* Cache Storage indisponible */ }
}
let versionCheckRunning = false;
async function checkServedVersion() {
  if (versionCheckRunning) return;
  versionCheckRunning = true;
  try {
    const res = await fetch('/api/health?check=' + Date.now(), {
      credentials: 'same-origin', cache: 'no-store',
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const served = data && typeof data.version === 'string' ? data.version : '';
    if (!served || served === APP_VERSION) return;
    const guard = 'cartel_ai_reloaded_for_' + served;
    try {
      if (sessionStorage.getItem(guard)) return;
    } catch { /* sessionStorage indisponible */ }
    const draft = ['#input', '#side-input'].some((sel) => {
      const el = document.querySelector(sel);
      return el && el.value && el.value.trim();
    });
    const generating = ['#stop-btn', '#side-stop'].some((sel) => {
      const el = document.querySelector(sel);
      return el && !el.hidden;
    });
    if (draft || generating) return;
    try { sessionStorage.setItem(guard, '1'); } catch { /* ignore */ }
    window.location.reload();
  } catch { /* hors ligne : on garde l'interface actuelle */ }
  finally { versionCheckRunning = false; }
}
purgeBrowserCaches();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) checkServedVersion();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkServedVersion();
});
const LS_CONVS = GUEST_MODE ? 'cartel_ai_guest_conversations_v1' : 'cartel_ai_conversations_v1';
const LS_ACTIVE = GUEST_MODE ? 'cartel_ai_guest_active_conversation' : 'cartel_ai_active_conversation';
const LS_PROVIDER = GUEST_MODE ? 'cartel_ai_guest_provider' : 'cartel_ai_provider';
const PROVIDERS = {
  standard: { id: 'standard', label: 'Cartel Standard',
    lsKey: 'cartel_standard_api_key', defaultModel: 'cartel/qwen4-35b-a3b-uncensored' },
  pro: { id: 'pro', label: 'Cartel Pro',
    lsKey: 'cartel_pro_api_key', defaultModel: '' },
  max: { id: 'max', label: 'Cartel Max',
    lsKey: 'cartel_max_api_key', defaultModel: 'cartel/glm-5.3-flash' },
};
/* Logos de modèles v17.1, intégrés localement, aucun appel externe.
   Tracés officiels par famille : Simple Icons 16.35.0 (CC0 1.0) pour
   Claude, Anthropic, Google, Gemini, Meta, Qwen, DeepSeek, Mistral AI,
   Kimi, GLM, NVIDIA, Perplexity, MiniMax, Xiaomi, ByteDance et
   PaddlePaddle ; Font Awesome Free 7.3.1 (CC BY 4.0, attribution dans le
   README) pour OpenAI et Microsoft. Les marques restent la propriété de
   leurs détenteurs, usage d'identification uniquement. Familles sans
   source sous licence compatible : monogramme propre, jamais un faux
   logo officiel. */
const MODEL_LOGOS = {
  claude: { label: "Claude", color: '#D97757', viewBox: '0 0 24 24', path: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z' },
  anthropic: { label: "Anthropic", color: '#E8E3D9', viewBox: '0 0 24 24', path: 'M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z' },
  google: { label: "Google", color: '#4285F4', viewBox: '0 0 24 24', path: 'M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z' },
  gemini: { label: "Gemini", color: '#8E75B2', viewBox: '0 0 24 24', path: 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81' },
  meta: { label: "Meta", color: '#4D9FFF', viewBox: '0 0 24 24', path: 'M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z' },
  qwen: { label: "Qwen", color: '#8B7CFF', viewBox: '0 0 24 24', path: 'M23.919 14.545 20.817 9.17l1.47-2.544a.56.56 0 0 0 0-.566l-1.633-2.83a.57.57 0 0 0-.49-.283h-6.207L12.487.402a.57.57 0 0 0-.49-.284H8.732a.56.56 0 0 0-.49.284L5.139 5.775h-2.94a.56.56 0 0 0-.49.284L.077 8.887a.56.56 0 0 0 0 .567L3.18 14.83l-1.47 2.545a.56.56 0 0 0 0 .566l1.634 2.83a.57.57 0 0 0 .49.283h6.205l1.47 2.545a.57.57 0 0 0 .49.284h3.266a.57.57 0 0 0 .49-.284l3.104-5.375h2.94a.57.57 0 0 0 .49-.283l1.634-2.828a.55.55 0 0 0-.004-.568M8.733.686l1.634 2.828-1.634 2.828H21.8L20.164 9.17H7.425L5.63 6.06Zm1.306 19.801-6.205-.002 1.634-2.83h3.265L2.201 6.344h3.267q3.182 5.517 6.367 11.032zm10.124-5.66L18.53 12l-6.532 11.315-1.634-2.83c2.129-3.673 4.25-7.351 6.373-11.028h3.592l3.102 5.374z' },
  deepseek: { label: "DeepSeek", color: '#6E9BFF', viewBox: '0 0 24 24', path: 'M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45' },
  mistral: { label: "Mistral AI", color: '#FA520F', viewBox: '0 0 24 24', path: 'M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z' },
  kimi: { label: "Kimi", color: '#E8E8E8', viewBox: '0 0 24 24', path: 'M21.765.351C22.998.351 24 1.353 24 2.586S22.998 4.82 21.765 4.82h-1.974c-.15 0-.26-.12-.26-.26V2.586A2.237 2.237 0 0 1 21.765.35M9.41 13.388l8.447-8.377c.16-.16.07-.471-.14-.471h-4.55s-.1.02-.14.06l-9.099 9.029c-.14.14-.35.02-.35-.21V4.81c0-.15-.1-.27-.221-.27H.22c-.12 0-.22.12-.22.27v18.57c0 .15.1.27.22.27h3.137c.12 0 .22-.12.22-.27v-3.79c0-.08.03-.16.08-.21l2.826-2.796c.07-.07.16-.08.241-.03l7.546 5.551a8.9 8.9 0 0 0 4.018 1.493c.12.01.23-.11.23-.27V19.76c0-.14-.08-.25-.19-.26a5.8 5.8 0 0 1-2.355-.942l-6.533-4.73c-.14-.09-.15-.32-.03-.441' },
  glm: { label: "GLM", color: '#E8E8E8', viewBox: '0 0 24 24', path: 'M12.606 1.806l-1.677 2.388c-0.258 0.374-0.697 0.606-1.161 0.606h-9.162V1.794C0.594 1.806 12.606 1.806 12.606 1.806zM24 1.806L9.6 22.206 0 22.206 14.4 1.806zM11.394 22.206l1.69-2.4c0.258-0.374 0.697-0.606 1.161-0.606h9.149v3.006H11.394z' },
  nvidia: { label: "NVIDIA", color: '#76B900', viewBox: '0 0 24 24', path: 'M8.948 8.798v-1.43a6.7 6.7 0 0 1 .424-.018c3.922-.124 6.493 3.374 6.493 3.374s-2.774 3.851-5.75 3.851c-.398 0-.787-.062-1.158-.185v-4.346c1.528.185 1.837.857 2.747 2.385l2.04-1.714s-1.492-1.952-4-1.952a6.016 6.016 0 0 0-.796.035m0-4.735v2.138l.424-.027c5.45-.185 9.01 4.47 9.01 4.47s-4.08 4.964-8.33 4.964c-.37 0-.733-.035-1.095-.097v1.325c.3.035.61.062.91.062 3.957 0 6.82-2.023 9.593-4.408.459.371 2.34 1.263 2.73 1.652-2.633 2.208-8.772 3.984-12.253 3.984-.335 0-.653-.018-.971-.053v1.864H24V4.063zm0 10.326v1.131c-3.657-.654-4.673-4.46-4.673-4.46s1.758-1.944 4.673-2.262v1.237H8.94c-1.528-.186-2.73 1.245-2.73 1.245s.68 2.412 2.739 3.11M2.456 10.9s2.164-3.197 6.5-3.533V6.201C4.153 6.59 0 10.653 0 10.653s2.35 6.802 8.948 7.42v-1.237c-4.84-.6-6.492-5.936-6.492-5.936z' },
  perplexity: { label: "Perplexity", color: '#1FB8CD', viewBox: '0 0 24 24', path: 'M22.3977 7.0896h-2.3106V.0676l-7.5094 6.3542V.1577h-1.1554v6.1966L4.4904 0v7.0896H1.6023v10.3976h2.8882V24l6.932-6.3591v6.2005h1.1554v-6.0469l6.9318 6.1807v-6.4879h2.8882V7.0896zm-3.4657-4.531v4.531h-5.355l5.355-4.531zm-13.2862.0676 4.8691 4.4634H5.6458V2.6262zM2.7576 16.332V8.245h7.8476l-6.1149 6.1147v1.9723H2.7576zm2.8882 5.0404v-3.8852h.0001v-2.6488l5.7763-5.7764v7.0111l-5.7764 5.2993zm12.7086.0248-5.7766-5.1509V9.0618l5.7766 5.7766v6.5588zm2.8882-5.0652h-1.733v-1.9723L13.3948 8.245h7.8478v8.087z' },
  minimax: { label: "MiniMax", color: '#E73562', viewBox: '0 0 24 24', path: 'M11.43 3.92a.86.86 0 1 0-1.718 0v14.236a1.999 1.999 0 0 1-3.997 0V9.022a.86.86 0 1 0-1.718 0v3.87a1.999 1.999 0 0 1-3.997 0V11.49a.57.57 0 0 1 1.139 0v1.404a.86.86 0 0 0 1.719 0V9.022a1.999 1.999 0 0 1 3.997 0v9.134a.86.86 0 0 0 1.719 0V3.92a1.998 1.998 0 1 1 3.996 0v11.788a.57.57 0 1 1-1.139 0zm10.572 3.105a2 2 0 0 0-1.999 1.997v7.63a.86.86 0 0 1-1.718 0V3.923a1.999 1.999 0 0 0-3.997 0v16.16a.86.86 0 0 1-1.719 0V18.08a.57.57 0 1 0-1.138 0v2a1.998 1.998 0 0 0 3.996 0V3.92a.86.86 0 0 1 1.719 0v12.73a1.999 1.999 0 0 0 3.996 0V9.023a.86.86 0 1 1 1.72 0v6.686a.57.57 0 0 0 1.138 0V9.022a2 2 0 0 0-1.998-1.997' },
  xiaomi: { label: "Xiaomi", color: '#FF6900', viewBox: '0 0 24 24', path: 'M12 0C8.016 0 4.756.255 2.493 2.516.23 4.776 0 8.033 0 12.012c0 3.98.23 7.235 2.494 9.497C4.757 23.77 8.017 24 12 24c3.983 0 7.243-.23 9.506-2.491C23.77 19.247 24 15.99 24 12.012c0-3.984-.233-7.243-2.502-9.504C19.234.252 15.978 0 12 0zM4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z' },
  bytedance: { label: "ByteDance", color: '#4DA3FF', viewBox: '0 0 24 24', path: 'M19.8772 1.4685L24 2.5326v18.9426l-4.1228 1.0563V1.4685zm-13.3481 9.428l4.115 1.0641v8.9786l-4.115 1.0642v-11.107zM0 2.572l4.115 1.0642v16.7354L0 21.428V2.572zm17.4553 5.6205v11.107l-4.1228-1.0642V9.2568l4.1228-1.0642z' },
  paddle: { label: "PaddlePaddle", color: '#4DA3FF', viewBox: '0 0 24 24', path: 'M12.17185 4.8315c-.6339 0-1.15033.51448-1.15033 1.14833s.51643 1.15033 1.15033 1.15033 1.14833-.51643 1.14833-1.15033-.51448-1.14833-1.14833-1.14833zm9.9916 0c-.6339 0-1.15033.51448-1.15033 1.14833s.51643 1.15033 1.15033 1.15033c.6339 0 1.14833-.51643 1.14833-1.15033S22.7973 4.8315 22.16345 4.8315zM6.67238 8.00711c-.0331 0-.06258.01885-.07617.04883l-1.95298 4.29274H.75286c-.05136 0-.09805.02932-.11913.07616l-.62691 1.39832c-.02155.04809.01363.10351.0664.10351h3.85327l-2.32796 5.1208c-.02545.0559.01465.12108.07617.12108h1.6561c.0331 0 .06438-.02064.07812-.05078l4.9977-10.99134c.02529-.0559-.01481-.11913-.07617-.11913zm3.4783 0c-.02484 0-.0483.01431-.0586.0371l-.58004 1.28513c-.01905.04216.01237.08984.05859.08984h1.02334c.21703-.00312.37745.01142.55466.03906.82499.12818 1.33602.73302 1.32412 1.5351-.01124.75786-.64035 1.36123-1.39832 1.36123H7.40865c-.06245 0-.11876.03691-.14452.09374l-.60935 1.33972c-.0295.0648.0188.13671.08984.13671h4.28495c1.77679 0 3.1942-1.5331 2.99592-3.2986-.1616-1.43981-1.34012-2.56875-2.81033-2.61894-.01327-.00047-.02641.0011-.03906.0039a.06152.06152 0 0 0-.02148-.0039zm6.4762 0c-.0331 0-.06438.0187-.07812.04883l-4.9977 10.99134c-.0253.0559.01676.12108.07812.12108h1.6561c.03294 0 .06259-.0208.07617-.05078l4.9997-10.99134c.02545-.0559-.01661-.11913-.07813-.11913zm3.4783 0c-.02498 0-.04633.01431-.05664.0371l-.58005 1.28513c-.01889.04216.01058.08984.05664.08984h1.02334c.21717-.00312.37744.01142.55465.03906.825.12818 1.33782.73302 1.32612 1.5351-.0114.75786-.64034 1.36123-1.39831 1.36123h-3.66778c-.06246 0-.11876.03691-.14452.09374l-.60935 1.33972c-.02934.0648.01864.13671.08984.13671h4.28494c1.7766 0 3.1961-1.5331 2.99782-3.2986-.16159-1.43981-1.34222-2.56875-2.81233-2.61894-.01343-.00047-.02642.0011-.03906.0039a.0611.0611 0 0 0-.02148-.0039z' },
  openai: { label: "OpenAI", color: '#E8E8E8', viewBox: '0 0 512 512', path: 'M196.4 185.8l0-48.6c0-4.1 1.5-7.2 5.1-9.2l97.8-56.3c13.3-7.7 29.2-11.3 45.6-11.3 61.4 0 100.4 47.6 100.4 98.3 0 3.6 0 7.7-.5 11.8L343.3 111.1c-6.1-3.6-12.3-3.6-18.4 0L196.4 185.8zM424.7 375.2l0-116.2c0-7.2-3.1-12.3-9.2-15.9L287 168.4 329 144.3c3.6-2 6.7-2 10.2 0L437 200.7c28.2 16.4 47.1 51.2 47.1 85 0 38.9-23 74.8-59.4 89.6l0 0zM166.2 272.8l-42-24.6c-3.6-2-5.1-5.1-5.1-9.2l0-112.6c0-54.8 42-96.3 98.8-96.3 21.5 0 41.5 7.2 58.4 20L175.4 108.5c-6.1 3.6-9.2 8.7-9.2 15.9l0 148.5 0 0zm90.4 52.2l-60.2-33.8 0-71.7 60.2-33.8 60.2 33.8 0 71.7-60.2 33.8zm38.7 155.7c-21.5 0-41.5-7.2-58.4-20l100.9-58.4c6.1-3.6 9.2-8.7 9.2-15.9l0-148.5 42.5 24.6c3.6 2 5.1 5.1 5.1 9.2l0 112.6c0 54.8-42.5 96.3-99.3 96.3l0 0zM173.8 366.5L76.1 310.2c-28.2-16.4-47.1-51.2-47.1-85 0-39.4 23.6-74.8 59.9-89.6l0 116.7c0 7.2 3.1 12.3 9.2 15.9l128 74.2-42 24.1c-3.6 2-6.7 2-10.2 0zm-5.6 84c-57.9 0-100.4-43.5-100.4-97.3 0-4.1 .5-8.2 1-12.3l100.9 58.4c6.1 3.6 12.3 3.6 18.4 0l128.5-74.2 0 48.6c0 4.1-1.5 7.2-5.1 9.2l-97.8 56.3c-13.3 7.7-29.2 11.3-45.6 11.3l0 0zm127 60.9c62 0 113.7-44 125.4-102.4 57.3-14.9 94.2-68.6 94.2-123.4 0-35.8-15.4-70.7-43-95.7 2.6-10.8 4.1-21.5 4.1-32.3 0-73.2-59.4-128-128-128-13.8 0-27.1 2-40.4 6.7-23-22.5-54.8-36.9-89.6-36.9-62 0-113.7 44-125.4 102.4-57.3 14.8-94.2 68.6-94.2 123.4 0 35.8 15.4 70.7 43 95.7-2.6 10.8-4.1 21.5-4.1 32.3 0 73.2 59.4 128 128 128 13.8 0 27.1-2 40.4-6.7 23 22.5 54.8 36.9 89.6 36.9z' },
  microsoft: { label: "Microsoft", color: '#4DA3FF', viewBox: '0 0 448 512', path: 'M0 32l214.6 0 0 214.6-214.6 0 0-214.6zm233.4 0l214.6 0 0 214.6-214.6 0 0-214.6zM0 265.4l214.6 0 0 214.6-214.6 0 0-214.6zm233.4 0l214.6 0 0 214.6-214.6 0 0-214.6z' },
  xai: { label: "xAI", color: '#E8E8E8', monogram: 'xAI' },
  cohere: { label: "Cohere", color: '#FF7759', monogram: 'Co' },
  flux: { label: "FLUX", color: '#E8E8E8', monogram: 'FL' },
  ibm: { label: "IBM", color: '#4DA3FF', monogram: 'IBM' },
  stability: { label: "Stability AI", color: '#A78BFA', monogram: 'St' },
  allen: { label: "Allen AI", color: '#4DA3FF', monogram: 'AI' },
  internlm: { label: "InternLM", color: '#4DA3FF', monogram: 'In' },
  openbmb: { label: "OpenBMB", color: '#4DA3FF', monogram: 'OB' },
  nanbeige: { label: "Nanbeige", color: '#E8E8E8', monogram: 'Nb' },
  ornith: { label: "Ornith", color: '#E8E8E8', monogram: 'Or' },
  venice: { label: "Venice", color: '#E8E8E8', monogram: 'Ve' },
  recursive: { label: "Recursive", color: '#E8E8E8', monogram: 'Re' },
  radix: { label: "RadixArk", color: '#E8E8E8', monogram: 'Ra' },
  dots: { label: "dots.ocr", color: '#E8E8E8', monogram: 'do' },
  sao: { label: "Sao10K", color: '#E8E8E8', monogram: 'S1' },
  huihui: { label: "Huihui", color: '#E8E8E8', monogram: 'Hu' },
  davidau: { label: "DavidAU", color: '#E8E8E8', monogram: 'DA' },
  empero: { label: "Empero", color: '#E8E8E8', monogram: 'Em' },
  edama: { label: "Edama", color: '#E8E8E8', monogram: 'Ed' },
  ifm: { label: "IFM", color: '#E8E8E8', monogram: 'IF' },
  servicenow: { label: "ServiceNow", color: '#62D84E', monogram: 'SN' },
  huggingface: { label: "Hugging Face", color: '#FFD21E', monogram: 'HF' },
};
function modelLogoKeyFor(model, provider) {
  const meta = model && typeof model === 'object' ? model : null;
  if (meta && typeof meta.logo === 'string' && MODEL_LOGOS[meta.logo]) return meta.logo;
  const id = meta ? meta.id : model;
  const text = ((meta && meta.family ? meta.family : '') + ' ' +
    String(id || '')).toLowerCase();
  const rules = [
    [/claude/, 'claude'], [/anthropic/, 'anthropic'],
    [/nano-banana|gemini/, 'gemini'], [/gemma|google/, 'google'],
    [/gpt|chatgpt|openai/, 'openai'], [/llama|meta|muse/, 'meta'],
    [/qwen|qwq/, 'qwen'], [/deepseek/, 'deepseek'],
    [/mistral|mixtral|codestral|devstral|magistral|ministral/, 'mistral'],
    [/grok|xai/, 'xai'], [/kimi|moonshot/, 'kimi'],
    [/glm|z-ai|zai/, 'glm'], [/cohere|command|north/, 'cohere'],
    [/nvidia|nemotron/, 'nvidia'], [/microsoft|phi-/, 'microsoft'],
    [/flux/, 'flux'], [/perplexity|sonar/, 'perplexity'],
    [/minimax/, 'minimax'], [/xiaomi|mimo/, 'xiaomi'],
    [/granite|ibm/, 'ibm'], [/bytedance|seed|ui-tars/, 'bytedance'],
    [/paddle|ocr/, 'paddle'], [/stability|stable-diffusion|sdxl/, 'stability'],
    [/allen|olmo|tulu/, 'allen'], [/internlm/, 'internlm'],
    [/minicpm|openbmb/, 'openbmb'], [/nanbeige/, 'nanbeige'],
    [/ornith/, 'ornith'], [/venice|dolphin/, 'venice'],
    [/recursive|flint/, 'recursive'], [/radix/, 'radix'],
    [/dots/, 'dots'], [/lunaris|sao10k/, 'sao'], [/huihui/, 'huihui'],
    [/davidau/, 'davidau'], [/empero/, 'empero'], [/edama/, 'edama'],
    [/apriel|servicenow/, 'servicenow'], [/huggingface/, 'huggingface'],
  ];
  for (const [pattern, key] of rules) if (pattern.test(text)) return key;
  return null;
}
function modelLogoHtml(model, provider, extraClass) {
  const key = modelLogoKeyFor(model, provider);
  const logo = key ? MODEL_LOGOS[key] : null;
  const cls = 'model-logo' + (extraClass ? ' ' + extraClass : '');
  if (!logo) {
    const raw = String((model && model.id) || model || 'M').split('/').pop() || 'M';
    const initials = raw.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'M';
    return '<span class="' + cls + ' monogram" aria-hidden="true">' + esc(initials) + '</span>';
  }
  const title = GUEST_MODE ? 'Logo du modèle' : 'Logo ' + logo.label;
  if (logo.path) {
    return '<span class="' + cls + '" role="img" aria-label="' + esc(title) +
      '" title="' + esc(title) + '"><svg width="18" height="18" viewBox="' +
      logo.viewBox + '" aria-hidden="true"><path d="' + logo.path +
      '" fill="' + logo.color + '"/></svg></span>';
  }
  return '<span class="' + cls + ' monogram" role="img" aria-label="' + esc(title) +
    '" title="' + esc(title) + '" style="color:' + logo.color + '">' +
    esc(logo.monogram) + '</span>';
}
function normalizeProviderId(id) {
  return PROVIDERS[id] ? id : 'standard';
}
/* Migration des conversations existantes vers les identifiants publics
   neutres : transformation générique du dernier segment, sans aucun
   Les conversations sont conservées telles quelles. */
function publicModelId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (raw.startsWith('cartel/')) return raw;
  const tail = raw.split('/').filter(Boolean).pop() || 'modele';
  const slug = tail.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 80);
  return 'cartel/' + (slug || 'modele');
}
function migrateNotice(content) {
  const text = String(content || '');
  if (!text.includes('Changement de modèle') && !text.includes('Changement d’accès')) {
    return text.replace(/https?:\/\/[^\s)]+/gi, 'Cartel AI');
  }
  const modelIn = (segment) => {
    const tokens = String(segment || '').split(/\s+/).filter(Boolean);
    const token = [...tokens].reverse().find((t) =>
      /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(t) && /[/.-]/.test(t) &&
      !/^(changement|de|modèle|d’accès)$/i.test(t));
    return token ? publicModelId(token) : '';
  };
  const parts = text.split('→');
  if (parts.length >= 2) {
    const before = modelIn(parts[0]);
    const after = modelIn(parts[1]);
    if (before && after) return 'Changement de modèle  ' + before + '  →  ' + after;
    if (after) return 'Changement de modèle  →  ' + after;
  }
  const only = modelIn(text);
  return only ? 'Changement de modèle  →  ' + only : 'Changement d’accès';
}
function displayModelId(id) { return publicModelId(id || ''); }
function providerInfo(id) { return PROVIDERS[normalizeProviderId(id)]; }
/* Appels même origine, trois accès. */
function modelsRequest(info, key) {
  if (GUEST_MODE) return fetch('/api/guest/models', { credentials: 'same-origin', cache: 'no-store' });
  return fetch('/api/proxy/models', {
    method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ access: info.id }),
  });
}
function imageRequest(info, key, payload, signal) {
  if (GUEST_MODE) return fetch('/api/guest/image', {
    method: 'POST', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
  return fetch('/api/proxy/image', {
    method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
}
function projectRequest(info, key, payload, signal) {
  if (GUEST_MODE) return fetch('/api/guest/project', {
    method: 'POST', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
  return fetch('/api/proxy/project', {
    method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
}
function chatRequest(info, key, payload, signal) {
  if (GUEST_MODE) return fetch('/api/guest/chat', {
    method: 'POST', cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
  return fetch('/api/proxy/chat', {
    method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
}
function providerOf(conv) { return normalizeProviderId(conv && conv.provider); }
function sideProviderOf(conv) {
  const side = conv && conv.side;
  return side && side.provider ? normalizeProviderId(side.provider) : providerOf(conv);
}
function numOrNull(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
  return null;
}
function pickNum(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) { const n = numOrNull(obj[k]); if (n != null) return n; }
  return null;
}
function fmtCtx(v) {
  const n = numOrNull(v);
  if (n == null) return typeof v === 'string' ? v : '';
  if (n >= 1e6) return (Math.round(n / 1e5) / 10).toString().replace('.', ',') + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(n);
}
/* Modèles normalisés : identifiant, famille, contexte, capacités. */
function normalizeModel(m, provider) {
  if (!m || typeof m !== 'object' || !m.id) return null;
  const id = publicModelId(m.id);
  return {
    id,
    label: typeof m.label === 'string' && m.label ? m.label : id.slice('cartel/'.length),
    family: GUEST_MODE ? '' : (typeof m.family === 'string' && m.family ? m.family : providerInfo(provider).label),
    ctx: typeof m.ctx === 'string' ? m.ctx : '',
    vision: typeof m.vision === 'boolean' ? m.vision : null,
    reasoning: typeof m.reasoning === 'boolean' ? m.reasoning : null,
    imageGeneration: typeof m.imageGeneration === 'boolean' ? m.imageGeneration : null,
    imageSizes: Array.isArray(m.imageSizes)
      ? m.imageSizes.filter((x) => typeof x === 'string').slice(0, 24) : [],
    files: typeof m.files === 'boolean' ? m.files : m.imageGeneration !== true,
    priceIn: numOrNull(m.priceIn),
    priceOut: numOrNull(m.priceOut),
    free: m.free === true,
    logo: typeof m.logo === 'string' && MODEL_LOGOS[m.logo] ? m.logo : null,
  };
}
function extractContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((part) => (part && (part.text || part.content)) || '').join('');
  return '';
}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const fmtInt = (n) => new Intl.NumberFormat('fr-FR').format(Math.round(n || 0));
const fmtCost = (n) => (n || 0).toFixed(4).replace('.', ',') + ' $';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function copyTextExact(text) {
  const exact = String(text == null ? '' : text);
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(exact);
    return;
  }
  const area = document.createElement('textarea');
  area.value = exact;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, exact.length);
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('Copie impossible.');
}

let activeProvider = normalizeProviderId(localStorage.getItem(LS_PROVIDER));
let modelsByProvider = { standard: [], pro: [], max: [] };
let liveByProvider = { standard: false, pro: false, max: false };
let errorByProvider = { standard: '', pro: '', max: '' };
let modalProvider = activeProvider;
function modelsFor(provider) { return modelsByProvider[provider] || []; }
function defaultModelFor(provider) {
  const list = modelsFor(provider);
  const preferred = providerInfo(provider).defaultModel;
  const firstChat = list.find((model) => model.imageGeneration !== true) || list[0];
  if (GUEST_MODE) {
    return list.some((model) => model.id === preferred)
      ? preferred : (firstChat ? firstChat.id : '');
  }
  return preferred || (firstChat ? firstChat.id : '');
}
let conversations = loadConversations();
let activeId = localStorage.getItem(LS_ACTIVE) || (conversations[0] && conversations[0].id) || null;
let attachedImage = null; // data URL
let sideAttachedImage = null; // data URL chat latéral
let abortCtrl = null;
let streaming = false;
let sessionTokens = 0, sessionCost = 0;
let modelFilter = 'all';
let modelTarget = 'main'; // 'main' | 'side' : quel sélecteur le modal alimente
let sideStreaming = false;
let sideAbortCtrl = null;
let guestAuthorizedModels = [];
let lastGuestModelsSignature = '';
let guestHeartbeatTimer = null;
let guestModelsLive = false;
let guestEnabledKnown = true;
let guestProfile = null;
let guestAccessState = null;
let guestEventSource = null;
let guestEventRetryTimer = null;
let guestEventRetryDelay = 1000;
let imageModeMain = false;
let imageModeSide = false;
let projectModeMain = false;
let projectModeSide = false;
let attachedProjectFiles = [];
let sideAttachedProjectFiles = [];
const projectDownloads = new Map();
const projectRequests = new Map();
let lastGuestQuotaSignature = '';

const ROBOT_SVG = '<svg width="38" height="38" viewBox="0 0 64 64" aria-hidden="true"><path d="M32 6v7" stroke="#e5484d" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="6" r="4" fill="#e5484d"/><rect x="10" y="15" width="44" height="36" rx="14" fill="#e5484d"/><rect x="4" y="27" width="7" height="14" rx="3.5" fill="#c93a3f"/><rect x="53" y="27" width="7" height="14" rx="3.5" fill="#c93a3f"/><circle cx="23" cy="31" r="4.2" fill="#2b0d0e"/><circle cx="41" cy="31" r="4.2" fill="#2b0d0e"/><path d="M24 42q8 6 16 0" stroke="#2b0d0e" stroke-width="3.4" fill="none" stroke-linecap="round"/></svg>';
const CHAT_ICO = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z"/></svg>';
/* Icônes inline : width/height en attributs, jamais géantes même sans CSS. */
function ico(w, paths) {
  return '<svg width="' + w + '" height="' + w + '" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ' +
    'aria-hidden="true">' + paths + '</svg>';
}
const ICO_COPY = ico(19, '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>');
const ICO_COPY_SM = ico(15, '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>');
const ICO_LIKE = ico(19, '<path d="M7 11v9H4v-9ZM7 11l4.2-7.2c1.6 0 2.6 1.1 2.4 2.7L13 10h6.2c1.2 0 2 1.1 1.7 2.3l-1.2 5.4c-.2 1.1-1.2 1.9-2.3 1.9H7"/>');
const ICO_DISLIKE = ico(19, '<path d="M17 13V4h3v9ZM17 13l-4.2 7.2c-1.6 0-2.6-1.1-2.4-2.7L11 14H4.8c-1.2 0-2-1.1-1.7-2.3l1.2-5.4C4.5 5.2 5.5 4.4 6.6 4.4H17"/>');
const ICO_REGEN = ico(19, '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4.5h-4.5"/>');
const ICO_SHARE = ico(19, '<path d="M12 15V4M8 7.5 12 3.5l4 4M5 13v6a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-6"/>');
const ICO_EDIT = ico(19, '<path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4Z"/>');
const ICO_SPARK = ico(18, '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4Z"/><path d="M19 15.5l.8 2.2 2.2.8-2.2.8L19 21.5l-.8-2.2-2.2-.8 2.2-.8Z"/>');
const ICO_CHEV = ico(16, '<path d="m6 9 6 6 6-6"/>');
const ICO_SWAP = ico(16, '<path d="M4 8h13M14 4.5 17.5 8 14 11.5M20 16H7M10 12.5 6.5 16l3.5 3.5"/>');
const ICO_FILE = ico(16, '<path d="M7 3h7l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V4.5A1.5 1.5 0 0 1 7 3Z"/><path d="M14 3v4h4"/>');
const ICO_TOKENS = ico(15, '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2"/>');
const ICO_COST = ico(15, '<rect x="4" y="6" width="16" height="13" rx="2.5"/><path d="M4 10.5h16M8 15.5h4"/>');
function shortModel(id){ return displayModelId(String(id||'').split('/').pop()); }
function relTime(ts){
  const d = Date.now() - (ts||0);
  if (d < 60e3) return "à l'instant";
  if (d < 3600e3) return 'il y a ' + Math.floor(d/60e3) + ' min';
  if (d < 86400e3) return 'il y a ' + Math.floor(d/3600e3) + ' h';
  const date = new Date(ts);
  const yest = new Date(); yest.setDate(yest.getDate()-1);
  if (date.toDateString() === yest.toDateString()) return 'hier';
  return date.toLocaleDateString('fr-FR', { day:'numeric', month:'short' });
}
function ensureSide(conv){
  if (!conv.side || typeof conv.side !== 'object')
    conv.side = { provider: providerOf(conv), model: conv.model || defaultModelFor(providerOf(conv)),
      effort: 'ultra', messages: [] };
  if (!Array.isArray(conv.side.messages)) conv.side.messages = [];
  conv.side.provider = conv.side.provider ? normalizeProviderId(conv.side.provider) : providerOf(conv);
  if (conv.side.model) conv.side.model = publicModelId(conv.side.model);
  if (!conv.side.model) conv.side.model = defaultModelFor(conv.side.provider);
  if (!conv.side.effort) conv.side.effort = 'ultra';
  return conv.side;
}

function loadConversations() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_CONVS) || '[]');
    if (!Array.isArray(raw)) return [];
    let migrated = false;
    const migrateMessage = (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.provider) m.provider = normalizeProviderId(m.provider);
      if (m.model) {
        const publicId = publicModelId(m.model);
        if (publicId !== m.model) migrated = true;
        m.model = publicId;
      }
      m.imageGenerating = false;
      m.projectGenerating = false;
      if (m.generatedImage && (typeof m.generatedImage !== 'string' ||
          !/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(m.generatedImage) ||
          m.generatedImage.length > 3500000)) delete m.generatedImage;
      if (m.role === 'notice') {
        const clean = migrateNotice(m.content || '');
        if (clean !== m.content) migrated = true;
        m.content = clean;
      }
    };
    for (const conv of raw) {
      if (!conv || typeof conv !== 'object') continue;
      conv.provider = normalizeProviderId(conv.provider);
      if (conv.model) {
        const publicId = publicModelId(conv.model);
        if (publicId !== conv.model) migrated = true;
        conv.model = publicId;
      }
      if (conv.side && typeof conv.side === 'object') {
        conv.side.provider = normalizeProviderId(conv.side.provider || conv.provider);
        if (conv.side.model) {
          const publicId = publicModelId(conv.side.model);
          if (publicId !== conv.side.model) migrated = true;
          conv.side.model = publicId;
        }
        if (Array.isArray(conv.side.messages)) conv.side.messages.forEach(migrateMessage);
      }
      if (Array.isArray(conv.messages)) conv.messages.forEach(migrateMessage);
    }
    if (migrated) {
      try { localStorage.setItem(LS_CONVS, JSON.stringify(raw)); } catch { /* mémoire seulement */ }
    }
    return raw;
  } catch { return []; }
}
function saveConversations() {
  try { localStorage.setItem(LS_CONVS, JSON.stringify(conversations)); }
  catch (e) { showError('Stockage local plein : supprime d’anciennes conversations ou des images jointes.'); }
  if (activeId) localStorage.setItem(LS_ACTIVE, activeId);
}
function getKey(provider) { return GUEST_MODE ? '' : (localStorage.getItem(providerInfo(provider || activeProvider).lsKey) || ''); }
let proKeyMigrationNeeded = false;
if (!GUEST_MODE) {
  const storedProKey = localStorage.getItem(PROVIDERS.pro.lsKey) || '';
  const expectedPrefix = 's' + 'k-';
  if (storedProKey && !storedProKey.startsWith(expectedPrefix)) {
    localStorage.removeItem(PROVIDERS.pro.lsKey);
    proKeyMigrationNeeded = true;
  }
}
function activeConv() { return conversations.find((c) => c.id === activeId) || null; }
function modelMeta(id, provider) {
  const prov = provider || activeProvider;
  const publicId = publicModelId(id || '');
  return modelsFor(prov).find((m) => m.id === publicId)
    || { id: publicId, label: publicId.slice('cartel/'.length),
      family: providerInfo(prov).label,
      ctx: '', vision: null, reasoning: null, imageGeneration: null, imageSizes: [], files: true,
      priceIn: null, priceOut: null,
      free: false, logo: null };
}
function isFree(id, provider) { return modelMeta(id, provider).free === true; }

function newConversation() {
  const conv = {
    id: uid(), title: 'Nouvelle conversation', provider: activeProvider,
    model: defaultModelFor(activeProvider),
    system: '', temperature: 0.7, maxTokens: '', reasoningEffort: 'high',
    messages: [], side: { provider: activeProvider, model: defaultModelFor(activeProvider),
      effort: 'ultra', messages: [] },
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  conversations.unshift(conv);
  activeId = conv.id;
  saveConversations(); renderAll();
  $('#input').focus();
  return conv;
}
function ensureConv() { return activeConv() || newConversation(); }

/* ---------------- Markdown (rendu sûr, maison) ---------------- */
function highlight(code) {
  const re = /(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`)|\b(const|let|var|function|return|if|else|for|while|class|import|from|export|new|await|async|def|print|True|False|None|true|false|null|void|int|public|private|static)\b|\b(\d+(?:\.\d+)?)\b/g;
  let out = '', last = 0, m;
  while ((m = re.exec(code)) !== null) {
    out += esc(code.slice(last, m.index));
    const cls = m[1] ? 'tok-c' : m[2] ? 'tok-s' : m[3] ? 'tok-k' : 'tok-n';
    out += '<span class="' + cls + '">' + esc(m[0]) + '</span>';
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}
function inlineMd(s) {
  let h = esc(s);
  h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  h = h.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return h;
}
function renderMarkdown(text) {
  const lines = String(text || '').split('\n');
  let html = '', i = 0, list = null;
  const closeList = () => { if (list) { html += list === 'ul' ? '</ul>' : '</ol>'; list = null; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      closeList();
      const lang = line.slice(3).trim();
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      const ext = { js:'js', javascript:'js', ts:'ts', typescript:'ts', py:'py', python:'py',
        html:'html', css:'css', json:'json', bash:'sh', sh:'sh', php:'php', java:'java',
        c:'c', cpp:'cpp', go:'go', rs:'rs', sql:'sql', yaml:'yml', yml:'yml' }[lang.toLowerCase()];
      const fname = ext ? 'code.' + ext : (lang || 'code');
      const source = buf.join('\n');
      const gutter = buf.map((_, n) => String(n + 1)).join('\n');
      const highlighted = buf.map((l) => highlight(l)).join('\n');
      html += '<div class="code-block"><div class="code-head"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="file-ico" aria-hidden="true">' + ICO_FILE + '</span>' +
        '<span class="fname">' + esc(fname) + '</span>' +
        '<button class="copy-code" type="button" data-copy-source="' +
        encodeURIComponent(source) + '">' + ICO_COPY_SM + 'Copier</button></div>' +
        '<div class="code-body"><pre class="code-gutter" aria-hidden="true">' + gutter + '</pre>' +
        '<pre class="code-pre"><code data-lang="' + esc(lang) + '">' + highlighted +
        '</code></pre></div></div>';
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      closeList();
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      html += '<table><thead><tr>' + cells(line).map((c) => '<th>' + inlineMd(c) + '</th>').join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        html += '<tr>' + cells(lines[i]).map((c) => '<td>' + inlineMd(c) + '</td>').join('') + '</tr>'; i++;
      }
      html += '</tbody></table>'; continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) { closeList(); const n = h[1].length; html += '<h' + n + '>' + inlineMd(h[2]) + '</h' + n + '>'; i++; continue; }
    if (/^\s*[-*]\s+/.test(line)) {
      if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; }
      html += '<li>' + inlineMd(line.replace(/^\s*[-*]\s+/, '')) + '</li>'; i++; continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; }
      html += '<li>' + inlineMd(line.replace(/^\s*\d+[.)]\s+/, '')) + '</li>'; i++; continue;
    }
    if (/^\s*>\s?/.test(line)) { closeList(); html += '<blockquote>' + inlineMd(line.replace(/^\s*>\s?/, '')) + '</blockquote>'; i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { closeList(); html += '<hr>'; i++; continue; }
    if (!line.trim()) { closeList(); i++; continue; }
    closeList(); html += '<p>' + inlineMd(line) + '</p>'; i++;
  }
  closeList();
  return html;
}

/* ---------------- Rendu interface ---------------- */
function renderConvList() {
  const q = ($('#conv-search').value || '').toLowerCase();
  const list = $('#conv-list');
  const items = conversations.filter((c) => !q || c.title.toLowerCase().includes(q) ||
    c.messages.some((m) => (m.content || '').toLowerCase().includes(q)));
  list.innerHTML = items.length ? '' : '<p class="muted" style="padding:6px 8px">Aucune conversation.</p>';
  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const startWeek = startToday.getTime() - 6 * 86400e3;
  const groups = [
    ["Aujourd'hui", items.filter((c) => (c.updatedAt || 0) >= startToday.getTime())],
    ['Cette semaine', items.filter((c) => (c.updatedAt || 0) >= startWeek && (c.updatedAt || 0) < startToday.getTime())],
    ['Plus anciennes', items.filter((c) => (c.updatedAt || 0) < startWeek)],
  ];
  for (const [label, group] of groups) {
    if (!group.length) continue;
    const h = document.createElement('div');
    h.className = 'conv-group'; h.textContent = label;
    list.appendChild(h);
    for (const c of group) {
      const row = document.createElement('div');
      row.className = 'conv-item' + (c.id === activeId ? ' active' : '');
      row.setAttribute('role', 'button'); row.tabIndex = 0;
      row.innerHTML = '<span class="conv-ico">' + CHAT_ICO + '</span>' +
        '<span class="conv-txt"><span class="t" title="' + esc(c.title) + '">' + esc(c.title) + '</span>' +
        '<span class="sub">' + esc(providerInfo(providerOf(c)).label + ' · ' + (shortModel(c.model) || 'modèle à choisir')) + ' · ' + relTime(c.updatedAt) + '</span></span>' +
        '<button class="dots" aria-label="Options de la conversation" aria-haspopup="menu">···</button>';
      const open = () => { activeId = c.id; saveConversations(); renderAll(); closeSidebarMobile(); };
      row.addEventListener('click', (e) => { if (!e.target.closest('.dots,.conv-menu')) open(); });
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === row) open(); });
      row.querySelector('.dots').addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.conv-menu').forEach((m) => m.remove());
        const menu = document.createElement('div');
        menu.className = 'conv-menu'; menu.setAttribute('role', 'menu');
        menu.innerHTML = '<button data-m="rename">Renommer</button>' +
          '<button data-m="export">Exporter en Markdown</button>' +
          '<button data-m="delete" class="danger">Supprimer</button>';
        row.appendChild(menu);
        menu.addEventListener('click', (ev) => {
          const act = ev.target.dataset && ev.target.dataset.m;
          menu.remove();
          if (act === 'rename') {
            const t = prompt('Nouveau titre de la conversation :', c.title);
            if (t && t.trim()) { c.title = t.trim().slice(0, 90); saveConversations(); renderConvList(); renderTopTitle(); }
          } else if (act === 'export') {
            exportConversation(c);
          } else if (act === 'delete') {
            if (!confirm('Supprimer définitivement « ' + c.title + ' » ?')) return;
            conversations = conversations.filter((x) => x.id !== c.id);
            if (activeId === c.id) activeId = conversations[0] ? conversations[0].id : null;
            saveConversations(); renderAll();
          }
        });
        setTimeout(() => document.addEventListener('click', function h2(ev) {
          if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', h2); }
        }), 0);
      });
      list.appendChild(row);
    }
  }
}
function renderTopTitle() {
  const conv = activeConv();
  $('#conv-title-top').textContent = ''; // absent de la référence : jamais affiché
}

function renderWelcome() {
  const conv = activeConv();
  const prov = conv ? providerOf(conv) : activeProvider;
  const hasKey = !!getKey(prov);
  const empty = !conv || conv.messages.filter((m) => m.role !== 'notice').length === 0;
  if (GUEST_MODE) {
    $('#welcome').innerHTML = empty ? `
    <div class="hero">
      <div class="logo-big" aria-hidden="true"><svg width="52" height="52" viewBox="0 0 100 100"><path d="M82 18 L36 18 L16 50 L36 82 L82 82 L66 64 L42 64 L34 50 L42 36 L66 36 Z" fill="#e5484d"/></svg></div>
      <h1>Cartel AI</h1>
      <p>Choisis Standard, Pro ou Max, puis un modèle. Pose ta question.</p>
      <div class="cards">
        <div class="card"><b>Messages</b><span>Tes messages restants sont affichés à gauche et en haut.</span></div>
        <div class="card"><b>Modèles</b><span>Les modèles sont séparés en Standard, Pro et Max.</span></div>
        <div class="card"><b>Discussion</b><span>Code copiable, images, projets ZIP et chat latéral sont disponibles.</span></div>
      </div>
    </div>` : '';
    return;
  }
  $('#welcome').innerHTML = empty ? `
    <div class="hero">
      <div class="logo-big" aria-hidden="true"><svg width="52" height="52" viewBox="0 0 100 100"><path d="M82 18 L36 18 L16 50 L36 82 L82 82 L66 64 L42 64 L34 50 L42 36 L66 36 Z" fill="#e5484d"/></svg></div>
      <h1>Cartel AI</h1>
      <p>Choisis Standard, Pro ou Max, puis un modèle. Pose ta question.</p>
      <div class="cards">
        <div class="card"><b>1 · Réglages</b><span>${hasKey
          ? providerInfo(prov).label + ' est prêt.'
          : 'Ajoute tes accès dans Réglages.'}</span>
          ${hasKey ? '' : '<br><button id="hero-key">Ouvrir les réglages →</button>'}</div>
        <div class="card"><b>2 · Accès et modèle</b><span>Choisis Standard, Pro ou Max, puis un modèle.</span></div>
        <div class="card"><b>3 · Discute</b><span>Pose ta question, joins une image, génère une image ou crée un projet ZIP complet.</span></div>
      </div>
    </div>` : '';
  const hk = $('#hero-key');
  if (hk) hk.addEventListener('click', () => { openModal('#settings-modal'); renderKeyStatus(); });
}

function reasoningHtml(reasoning, open) {
  if (!reasoning) return '';
  const steps = Math.max(1, reasoning.split(/\n\s*\n/).filter((x) => x.trim()).length);
  return '<details class="reasoning"' + (open ? ' open' : '') + '><summary>' +
    '<span class="spark" aria-hidden="true">' + ICO_SPARK + '</span> Raisonnement ' +
    '<span class="chev-r" aria-hidden="true">' + ICO_CHEV + '</span>' +
    '<span class="steps">' + steps + (steps > 1 ? ' étapes' : ' étape') + '</span></summary>' +
    '<div>' + esc(reasoning) + '</div></details>';
}
function metaBadges(m) {
  const out = [];
  if (m.model) out.push('<span class="meta-badge">' +
    modelLogoHtml(modelMeta(m.model, m.provider), m.provider, 'in-badge') +
    esc((m.provider ? providerInfo(m.provider).label + ' · ' : '') + displayModelId(m.model)) + '</span>');
  if (!GUEST_MODE && m.usage) out.push('<span class="meta-badge"><span class="meta-ico">' + ICO_TOKENS + '</span>' + fmtInt(m.usage.total) + ' tokens</span>');
  if (!GUEST_MODE && typeof m.cost === 'number') {
    const free = isFree(m.model, m.provider);
    out.push('<span class="meta-badge"><span class="meta-ico">' + ICO_COST + '</span>' + (free && m.cost === 0 ? '0,00 $ · gratuit' : '≈ ' + fmtCost(m.cost)) + '</span>');
  }
  return out.join('');
}
function contentWithReasoning(m, open) {
  const content = m.content || '';
  if (!m.reasoning) return '<div class="md">' + renderMarkdown(content) + '</div>';
  const splitAt = content.indexOf('\n\n');
  if (splitAt < 0)
    return '<div class="md">' + renderMarkdown(content) + '</div>' + reasoningHtml(m.reasoning, open);
  return '<div class="md">' + renderMarkdown(content.slice(0, splitAt)) + '</div>' +
    reasoningHtml(m.reasoning, open) +
    '<div class="md">' + renderMarkdown(content.slice(splitAt + 2)) + '</div>';
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' o';
  if (n < 1024 * 1024) return (Math.round(n / 102.4) / 10).toString().replace('.', ',') + ' Ko';
  return (Math.round(n / 1024 / 102.4) / 10).toString().replace('.', ',') + ' Mo';
}
function projectCardHtml(m, idx, side) {
  if (m.projectGenerating) {
    return '<div class="project-progress" role="status"><span class="typing" aria-label="Création du projet"><i></i><i></i><i></i></span><span>Création du projet ZIP…</span></div>';
  }
  if (!m.projectName || !Array.isArray(m.projectFiles)) return '';
  const action = side ? 'data-side-mact' : 'data-mact';
  const changes = m.projectChanges || {};
  const changeParts = [];
  const names = (list) => (Array.isArray(list) ? list : []).slice(0, 12).join(', ');
  if (changes.added && changes.added.length) changeParts.push('Ajoutés : ' + names(changes.added));
  if (changes.modified && changes.modified.length) changeParts.push('Modifiés : ' + names(changes.modified));
  if (changes.removed && changes.removed.length) changeParts.push('Supprimés : ' + names(changes.removed));
  if (changes.unchanged && changes.unchanged.length) {
    changeParts.push(changes.unchanged.length + ' fichier' +
      (changes.unchanged.length > 1 ? 's inchangés' : ' inchangé'));
  }
  const warnings = Array.isArray(m.projectWarnings) && m.projectWarnings.length
    ? '<div class="project-warnings">' + m.projectWarnings.map(esc).join('<br>') + '</div>' : '';
  const files = m.projectFiles.map((file) =>
    '<details class="project-file-row"><summary><span>' + esc(file.path) + '</span>' +
    '<small>' + esc(fmtBytes(file.size)) + '</small></summary>' +
    '<pre>' + esc(file.preview || '') + '</pre></details>').join('');
  return '<section class="project-card" aria-label="Projet ZIP">' +
    '<div class="project-card-head"><span class="project-file-ico" aria-hidden="true">' +
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 10v6M9.5 13.5 12 16l2.5-2.5"/></svg></span>' +
    '<div><h3>' + esc(m.projectFileName || (m.projectName + '.zip')) + '</h3>' +
    '<p>' + esc(m.content || 'Projet prêt.') + '</p></div></div>' +
    '<div class="project-meta"><span>' + m.projectFiles.length + ' fichier' +
    (m.projectFiles.length > 1 ? 's' : '') + '</span><span>' +
    esc(fmtBytes(m.projectZipSize)) + '</span></div>' +
    warnings +
    (changeParts.length ? '<div class="project-changes">' + changeParts.map(esc).join('<br>') + '</div>' : '') +
    '<div class="project-actions">' +
    '<button class="primary" ' + action + '="download-project" data-idx="' + idx + '">Télécharger le ZIP</button>' +
    '<button ' + action + '="regen-project" data-idx="' + idx + '">Régénérer</button></div>' +
    '<details class="project-files"><summary>Voir les fichiers</summary>' +
    '<div class="project-file-list">' + files + '</div></details></section>';
}
function userProjectFilesHtml(m) {
  if (!Array.isArray(m.projectInputFiles) || !m.projectInputFiles.length) return '';
  return '<div class="user-project-files">Fichiers joints : ' +
    esc(m.projectInputFiles.slice(0, 12).join(', ')) +
    (m.projectInputFiles.length > 12
      ? ' et ' + (m.projectInputFiles.length - 12) + ' autres' : '') + '</div>';
}
function msgHtml(m, idx) {
  if (m.role === 'notice') {
    return '<div class="notice" role="status"><span class="swap" aria-hidden="true">' + ICO_SWAP + '</span><span>' + esc(migrateNotice(m.content)) + '</span></div>';
  }
  if (m.role === 'user') {
    const img = m.image ? '<img class="attached" src="' + m.image + '" alt="Image jointe">' : '';
    return '<article class="msg user">' +
      '<div class="body"><div class="bubble">' + img + '<div>' +
      esc(m.content || '').replace(/\n/g, '<br>') + userProjectFilesHtml(m) + '</div></div>' +
      '<div class="msg-actions">' +
      '<button data-mact="copy" data-idx="' + idx + '" title="Copier" aria-label="Copier">' + ICO_COPY + '</button>' +
      '<button data-mact="edit" data-idx="' + idx + '" title="Modifier et renvoyer" aria-label="Modifier et renvoyer">' + ICO_EDIT + '</button>' +
      '</div></div></article>';
  }
  const project = projectCardHtml(m, idx, false);
  const generated = project || (m.imageGenerating
    ? '<div class="image-progress" role="status"><span class="typing" aria-label="Génération de l’image"><i></i><i></i><i></i></span><span>Génération de l’image…</span></div>'
    : (m.generatedImage
      ? '<img class="generated-image" src="' + m.generatedImage + '" alt="Image générée">' +
        '<div class="image-actions"><button data-mact="download-image" data-idx="' + idx + '">Télécharger</button>' +
        '<button data-mact="regen-image" data-idx="' + idx + '">Régénérer</button></div>'
      : ''));
  return '<article class="msg assistant"><span class="robot" aria-hidden="true">' + ROBOT_SVG + '</span>' +
    '<div class="body">' + generated + (m.generatedImage || m.imageGenerating || m.projectName || m.projectGenerating ? '' : contentWithReasoning(m)) +
    '<div class="msg-meta">' + metaBadges(m) + '</div>' +
    '<div class="msg-actions">' +
    '<button data-mact="copy" data-idx="' + idx + '" title="Copier" aria-label="Copier">' + ICO_COPY + '</button>' +
    '<button data-mact="like" data-idx="' + idx + '" title="Bonne réponse" aria-label="Bonne réponse"' +
      (m.feedback === 'like' ? ' class="active"' : '') + '>' + ICO_LIKE + '</button>' +
    '<button data-mact="dislike" data-idx="' + idx + '" title="Mauvaise réponse" aria-label="Mauvaise réponse"' +
      (m.feedback === 'dislike' ? ' class="active"' : '') + '>' + ICO_DISLIKE + '</button>' +
    '<button data-mact="regen" data-idx="' + idx + '" title="Régénérer" aria-label="Régénérer">' + ICO_REGEN + '</button>' +
    '<button data-mact="share" data-idx="' + idx + '" title="Partager (copie le texte)" aria-label="Partager">' + ICO_SHARE + '</button>' +
    '</div></div></article>';
}

function renderMessages() {
  const conv = activeConv();
  $('#messages').innerHTML = conv ? conv.messages.map(msgHtml).join('') : '';
  bindMessageActions();
  scrollBottom();
}
function bindMessageActions() {
  document.querySelectorAll('[data-mact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const conv = activeConv(); if (!conv || streaming) return;
      const idx = Number(btn.dataset.idx); const m = conv.messages[idx]; if (!m) return;
      if (btn.dataset.mact === 'download-project') {
        downloadProject(m);
      } else if (btn.dataset.mact === 'regen-project' ||
          (btn.dataset.mact === 'regen' && (m.projectName || m.projectPrompt))) {
        regenerateMainProject(idx);
      } else if (btn.dataset.mact === 'download-image') {
        downloadGeneratedImage(m);
      } else if (btn.dataset.mact === 'regen-image' ||
          (btn.dataset.mact === 'regen' && (m.generatedImage || m.imagePrompt))) {
        regenerateMainImage(idx);
      } else if (btn.dataset.mact === 'copy' || btn.dataset.mact === 'share') {
        const done = () => { btn.classList.add('active'); setTimeout(() => btn.classList.remove('active'), 1400); };
        if (btn.dataset.mact === 'share' && navigator.share) {
          navigator.share({ title: 'Cartel AI', text: m.content || '' }).catch(() => {});
        } else {
          copyTextExact(m.content || m.imagePrompt || '').then(done).catch(() => showError('Copie impossible.'));
        }
      } else if (btn.dataset.mact === 'like' || btn.dataset.mact === 'dislike') {
        m.feedback = m.feedback === btn.dataset.mact ? null : btn.dataset.mact;
        saveConversations(); renderMessages();
      } else if (btn.dataset.mact === 'regen') {
        conv.messages = conv.messages.slice(0, idx); saveConversations(); renderMessages(); generate();
      } else if (btn.dataset.mact === 'edit') {
        const t = prompt('Modifier ton message puis renvoyer :', m.content || '');
        if (t == null || !t.trim()) return;
        conv.messages = conv.messages.slice(0, idx);
        conv.messages.push({ role: 'user', content: t.trim(), image: m.image || null,
          imagePrompt: m.imagePrompt === true,
          projectPrompt: m.projectPrompt === true,
          projectInputFiles: m.projectInputFiles || [] });
        saveConversations(); renderMessages();
        if (m.projectPrompt) generateProjectMain(t.trim(), attachedProjectFiles);
        else if (m.imagePrompt) generateImageMain(t.trim()); else generate();
      }
    });
  });
}
function scrollBottom() {
  const sc = $('#chat-scroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}
function renderModelButton() {
  const conv = activeConv();
  const prov = conv ? providerOf(conv) : activeProvider;
  const id = conv ? conv.model : defaultModelFor(prov);
  const provSel = $('#provider-select');
  if (provSel) provSel.value = prov;
  const mainLogo = $('#model-btn-logo');
  if (mainLogo) mainLogo.innerHTML = id
    ? modelLogoHtml(modelMeta(id, prov), prov, 'in-composer') : '';
  $('#model-btn-name').textContent = id
    ? (window.innerWidth <= 640 ? shortModel(id) : displayModelId(id)) : 'Choisir un modèle';
  $('#model-btn').title = GUEST_MODE
    ? (id ? 'Modèle ' + providerInfo(prov).label + ' : ' + displayModelId(id) : 'Choisir un modèle ' + providerInfo(prov).label)
    : (id
      ? 'Choisir le modèle ' + providerInfo(prov).label + ' — actuel : ' + displayModelId(id)
      : 'Choisir le modèle ' + providerInfo(prov).label);
  const badge = $('#model-btn-badge');
  const meta = modelMeta(id, prov);
  const dot = document.querySelector('#model-btn .dot-sep');
  if (id && isFree(id, prov)) {
    badge.textContent = 'gratuit'; badge.className = 'model-badge free';
    badge.style.display = ''; if (dot) dot.style.display = '';
  } else if (!GUEST_MODE && id && meta.priceIn != null) {
    badge.textContent = meta.priceIn + ' $/M'; badge.className = 'model-badge paid';
    badge.style.display = ''; if (dot) dot.style.display = '';
  } else {
    badge.textContent = ''; badge.className = 'model-badge';
    badge.style.display = 'none'; if (dot) dot.style.display = 'none';
  }
  const eff = $('#effort-select');
  if (eff && conv) eff.value = conv.reasoningEffort || 'high';
  if (conv) {
    const side = ensureSide(conv);
    const sideProvSel = $('#side-provider-select');
    if (sideProvSel) sideProvSel.value = side.provider;
    const sideLogo = $('#side-model-logo');
    if (sideLogo) sideLogo.innerHTML = side.model
      ? modelLogoHtml(modelMeta(side.model, side.provider), side.provider, 'in-composer') : '';
    $('#side-model-name').textContent = side.model ? shortModel(side.model) : 'Choisir un modèle';
    $('#side-model-btn').title = GUEST_MODE
      ? (side.model ? 'Modèle ' + providerInfo(side.provider).label + ' du chat latéral : ' + displayModelId(side.model)
        : 'Modèle du chat latéral — à choisir')
      : (side.model
        ? 'Modèle du chat latéral (' + providerInfo(side.provider).label + ') — actuel : ' + displayModelId(side.model)
        : 'Modèle du chat latéral — à choisir');
    $('#side-effort').value = side.effort || 'ultra';
  }
  renderImageMode();
}

function renderSession() {
  const prof = $('#profile');
  if (prof) prof.title = 'Session : ' + fmtInt(sessionTokens) + ' tokens · ' + fmtCost(sessionCost);
}
function renderAll() { renderAccessOptions(); renderConvList(); renderWelcome(); renderMessages(); renderModelButton(); renderSession(); renderTopTitle(); renderSide(); }

function showError(text, retryFn) {
  const b = $('#error-banner');
  b.innerHTML = '<span style="flex:1">' + esc(text) + '</span>' +
    (retryFn ? '<button class="btn-ghost small" id="err-retry">Réessayer</button>' : '') +
    '<button class="btn-ghost small" id="err-close">Fermer</button>';
  b.hidden = false;
  $('#err-close').addEventListener('click', () => { b.hidden = true; });
  if (retryFn) $('#err-retry').addEventListener('click', () => { b.hidden = true; retryFn(); });
  scrollBottom();
}
function hideError() { $('#error-banner').hidden = true; }


/* ---------------- Session invité ---------------- */
function applyGuestUi() {
  if (!GUEST_MODE) return;
  document.body.classList.add('guest-mode');
  const card = $('#guest-card');
  if (card) card.hidden = false;
  const settings = $('#settings-modal');
  if (settings) settings.hidden = true;
}
function applyGuestPayload(data) {
  if (!data || typeof data !== 'object') return;
  if (data.accesses && typeof data.accesses === 'object') {
    guestAccessState = data.accesses;
  }
  if (Array.isArray(data.models)) {
    guestAuthorizedModels = data.models;
    // Correction v15.2 : les modèles autorisés reçus en direct (login,
    // heartbeat, événement SSE après un changement de réglages admin)
    // reconstruisent les catégories sans reconnexion ni rechargement.
    // Avant, ils étaient seulement stockés et l'affichage dépendait de
    // la liste amont, qui pouvait faire disparaître Standard.
    const signature = data.models
      .map((m) => (m && m.access ? m.access : '') + ':' + (m && m.id ? m.id : '') + ':' + (m && m.imageGeneration === true ? 'image' : ''))
      .join('|') + '|' + JSON.stringify(guestAccessState || {});
    if (signature !== lastGuestModelsSignature) {
      lastGuestModelsSignature = signature;
      for (const access of ['standard', 'pro', 'max']) {
        modelsByProvider[access] = data.models
          .filter((model) => model && model.access === access)
          .map((model) => normalizeModel(model, access)).filter(Boolean);
      }
      ensureGuestModelSelection();
      renderAccessOptions();
      renderModelButton();
      // Bascule Pro en direct : si l'autorisation vient d'être retirée,
      // l'onglet et les modèles Pro disparaissent aussi de la modale
      // ouverte, sans reconnexion.
      const modal = $('#model-modal');
      if (modal && !modal.hidden) renderModelList();
      renderMessages();
    }
  }
  if (!Array.isArray(data.models) && data.accesses) {
    renderAccessOptions();
    const modal = $('#model-modal');
    if (modal && !modal.hidden) renderModelList();
  }
  if (data.guest) { renderGuestQuota(data.guest); syncGuestPseudoOverlay(); }
  if (data.available === false && data.authenticated && guestEnabledKnown) {
    guestEnabledKnown = false;
    showError('L’accès invité est coupé pour le moment.');
  } else if (data.available !== false) {
    guestEnabledKnown = true;
  }
}
function renderGuestQuota(profile) {
  if (!GUEST_MODE) return;
  if (profile) guestProfile = profile;
  const guest = guestProfile;
  const card = $('#guest-card');
  const quota = $('#guest-quota');
  if (card) card.hidden = false;
  if (!guest) {
    if (quota) quota.hidden = true;
    const topQuota = $('#guest-quota-top');
    if (topQuota) topQuota.hidden = true;
    lastGuestQuotaSignature = '';
    return;
  }
  const total = Math.max(1, Math.floor(Number(guest.messageQuota) || 100));
  const used = Math.max(0, Math.floor(Number(guest.messagesUsed) || 0));
  const remaining = Math.max(0, Math.floor(
    Number.isFinite(Number(guest.messagesRemaining))
      ? Number(guest.messagesRemaining) : total - used));
  const remainingPercent = Math.min(100, Math.max(0,
    Number.isFinite(Number(guest.messageQuotaRemainingPercent))
      ? Number(guest.messageQuotaRemainingPercent) : (remaining / total) * 100));
  const topQuota = $('#guest-quota-top');
  const topQuotaValue = $('#guest-quota-top-value');
  if (topQuota) topQuota.hidden = false;
  if (topQuotaValue) topQuotaValue.textContent = fmtInt(remaining);
  const quotaSignature = [guest.pseudo, guest.name, total, used, remaining].join('|');
  if (quota && quotaSignature !== lastGuestQuotaSignature && lastGuestQuotaSignature) {
    quota.classList.remove('quota-pulse');
    void quota.offsetWidth;
    quota.classList.add('quota-pulse');
    setTimeout(() => quota.classList.remove('quota-pulse'), 700);
  }
  lastGuestQuotaSignature = quotaSignature;
  const name = guest.pseudo || (guest.kind === 'named' && guest.name ? guest.name : 'Invité');
  const nameEl = $('#guest-name');
  const avatar = $('#guest-avatar');
  const subtitle = $('#guest-subtitle');
  if (nameEl) nameEl.textContent = name;
  if (avatar) avatar.textContent = name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || 'I';
  if (subtitle) subtitle.textContent = (guest.kind === 'named' && guest.name && guest.pseudo && guest.name !== guest.pseudo
    ? guest.name + ' · ' : '') + fmtInt(remaining) + ' messages restants';
  const topPseudo = $('#guest-pseudo-top');
  if (topPseudo) topPseudo.textContent = guest.pseudo ? '@' + guest.pseudo : '';
  if (!quota) return;
  quota.hidden = false;
  const percentEl = $('#guest-quota-percent');
  const fill = $('#guest-quota-fill');
  const text = $('#guest-quota-text');
  if (percentEl) percentEl.textContent = fmtInt(remaining) + ' / ' + fmtInt(total);
  if (fill) fill.style.width = remainingPercent + '%';
  if (text) text.textContent = fmtInt(used) + ' utilisés · ' +
    fmtInt(remaining) + ' restants';
}
function guestProAuthorized() {
  return Boolean(GUEST_MODE && guestAccessState && guestAccessState.pro &&
    guestAccessState.pro.authorized === true);
}
function guestProUnavailableMessage() {
  return guestAccessState && guestAccessState.pro &&
    guestAccessState.pro.message
    ? guestAccessState.pro.message
    : 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.';
}
function guestAccessAvailable(access) {
  if (!GUEST_MODE) return true;
  // Personne autorisée Pro : l'onglet reste toujours visible, prêt ou
  // indisponible temporairement, jamais disparu en silence.
  if (access === 'pro' && guestProAuthorized()) return true;
  return modelsFor(access).length > 0;
}
function firstGuestAccess() {
  return ['standard', 'pro', 'max'].find((access) => modelsFor(access).length) ||
    (guestProAuthorized() ? 'pro' : 'standard');
}
function renderAccessOptions() {
  for (const select of [$('#provider-select'), $('#side-provider-select')]) {
    if (!select) continue;
    for (const option of select.options) {
      const available = guestAccessAvailable(option.value);
      option.disabled = !available;
      option.hidden = GUEST_MODE && !available;
    }
  }
  document.querySelectorAll('[data-provider-tab]').forEach((tab) => {
    const available = guestAccessAvailable(tab.dataset.providerTab);
    tab.disabled = !available;
    tab.hidden = GUEST_MODE && !available;
    tab.setAttribute('aria-selected', tab.dataset.providerTab === modalProvider ? 'true' : 'false');
  });
}
function showGuestLogin(message) {
  if (!GUEST_MODE) return;
  const overlay = $('#guest-login');
  if (overlay) overlay.hidden = false;
  const error = $('#guest-login-error');
  if (error) error.textContent = message || '';
  const input = $('#guest-code');
  if (input) setTimeout(() => input.focus(), 50);
}
function hideGuestLogin() {
  const overlay = $('#guest-login');
  if (overlay) overlay.hidden = true;
  const error = $('#guest-login-error');
  if (error) error.textContent = '';
}
function showGuestPseudo(changeMode) {
  if (!GUEST_MODE) return;
  const overlay = $('#guest-pseudo-overlay');
  if (!overlay) return;
  overlay.hidden = false;
  const title = $('#guest-pseudo-title');
  const text = $('#guest-pseudo-text');
  const input = $('#guest-pseudo-input');
  const cancel = $('#guest-pseudo-cancel');
  const error = $('#guest-pseudo-error');
  const suggestions = $('#guest-pseudo-suggestions');
  if (title) title.textContent = changeMode ? 'Changer de pseudo' : 'Choisis ton pseudo';
  if (text) text.textContent = changeMode
    ? 'Ton nouveau pseudo sera visible dans ton espace.'
    : 'Il te permettra d’être reconnu facilement. Il doit être unique.';
  if (input) input.value = changeMode && guestProfile ? (guestProfile.pseudo || '') : '';
  if (cancel) cancel.hidden = !changeMode;
  if (error) error.textContent = '';
  if (suggestions) suggestions.innerHTML = '';
  if (input) setTimeout(() => { input.focus(); input.select(); }, 50);
}
function hideGuestPseudo() {
  const overlay = $('#guest-pseudo-overlay');
  if (overlay) overlay.hidden = true;
}
function syncGuestPseudoOverlay() {
  if (!GUEST_MODE || !guestProfile) return;
  if (guestProfile.needsPseudo || !guestProfile.pseudo) showGuestPseudo(false);
}
async function guestJson(path, options) {
  const res = await fetch(path, Object.assign({
    credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
  }, options || {}));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data && data.error && data.error.message
      ? data.error.message : 'Une erreur est survenue. Réessaie.');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
function ensureGuestModelSelection() {
  if (!GUEST_MODE) return;
  const available = [];
  for (const access of ['standard', 'pro', 'max']) {
    for (const model of modelsFor(access)) available.push({ access, id: model.id });
  }
  if (!available.length) return;
  const fallback = available.find((item) =>
    modelMeta(item.id, item.access).imageGeneration !== true) || available[0];
  for (const conv of conversations) {
    if (!available.some((item) => item.access === providerOf(conv) && item.id === conv.model)) {
      conv.provider = fallback.access;
      conv.model = fallback.id;
    }
    const side = ensureSide(conv);
    if (!available.some((item) => item.access === side.provider && item.id === side.model)) {
      side.provider = fallback.access;
      side.model = fallback.id;
    }
  }
  const conv = activeConv();
  if (conv) {
    activeProvider = providerOf(conv);
    localStorage.setItem(LS_PROVIDER, activeProvider);
  }
  saveConversations();
}
async function fetchGuestModels() {
  let data;
  try {
    data = await guestJson('/api/guest/models');
  } catch (error) {
    guestModelsLive = false;
    if (guestAuthorizedModels.length) {
      for (const access of ['standard', 'pro', 'max']) {
        modelsByProvider[access] = guestAuthorizedModels
          .filter((model) => model && model.access === access)
          .map((model) => normalizeModel(model, access)).filter(Boolean);
      }
      ensureGuestModelSelection();
      renderAccessOptions();
      renderModelButton();
    }
    throw error;
  }
  const accesses = data.accesses || {};
  for (const access of ['standard', 'pro', 'max']) {
    const models = Array.isArray(accesses[access]) ? accesses[access] : [];
    modelsByProvider[access] = models
      .map((model) => normalizeModel(model, access)).filter(Boolean);
    liveByProvider[access] = true;
    errorByProvider[access] = '';
  }
  if (data.accessState && typeof data.accessState === 'object') {
    guestAccessState = data.accessState;
  }
  if (Array.isArray(data.data)) {
    guestAuthorizedModels = data.data;
    lastGuestModelsSignature = data.data
      .map((m) => (m && m.access ? m.access : '') + ':' + (m && m.id ? m.id : '') + ':' + (m && m.imageGeneration === true ? 'image' : ''))
      .join('|') + '|' + JSON.stringify(guestAccessState || {});
  }
  guestModelsLive = true;
  ensureGuestModelSelection();
  renderAccessOptions();
  return true;
}
function stopGuestEvents() {
  if (guestEventRetryTimer) clearTimeout(guestEventRetryTimer);
  guestEventRetryTimer = null;
  if (guestEventSource) guestEventSource.close();
  guestEventSource = null;
}
function startGuestEvents() {
  if (!GUEST_MODE || guestEventSource || !window.EventSource) return;
  const source = new EventSource('/api/guest/events');
  guestEventSource = source;
  const apply = (event) => {
    guestEventRetryDelay = 1000;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    applyGuestPayload(data);
  };
  source.addEventListener('guest', apply);
  const revoked = () => {
    stopGuestEvents();
    stopGuestHeartbeat();
    guestProfile = null;
    renderGuestQuota(null);
    showGuestLogin('Entre un nouveau code d’accès.');
  };
  source.addEventListener('revoked', revoked);
  source.addEventListener('deleted', revoked);
  source.onerror = () => {
    // Reconnexion manuelle avec backoff ; le heartbeat reste le repli
    // et continue d'actualiser le quota pendant la coupure SSE.
    if (guestEventSource === source) guestEventSource = null;
    source.close();
    if (guestEventRetryTimer) return;
    guestEventRetryTimer = setTimeout(() => {
      guestEventRetryTimer = null;
      if (guestProfile) startGuestEvents();
    }, guestEventRetryDelay);
    guestEventRetryDelay = Math.min(15000, guestEventRetryDelay * 2);
  };
}
async function guestHeartbeat() {
  if (!GUEST_MODE) return;
  try {
    const data = await guestJson('/api/guest/heartbeat', { method: 'POST', body: '{}' });
    applyGuestPayload(data);
  } catch (error) {
    if (error.status === 401) {
      stopGuestEvents();
      stopGuestHeartbeat();
      showGuestLogin('Entre à nouveau ton code d’accès.');
    }
  }
}
function startGuestHeartbeat() {
  if (!GUEST_MODE) return;
  startGuestEvents();
  if (guestHeartbeatTimer) return;
  guestHeartbeat();
  guestHeartbeatTimer = setInterval(guestHeartbeat, 15000);
}
function stopGuestHeartbeat() {
  if (guestHeartbeatTimer) clearInterval(guestHeartbeatTimer);
  guestHeartbeatTimer = null;
}
async function afterGuestLogin(data) {
  applyGuestPayload(data);
  hideGuestLogin();
  syncGuestPseudoOverlay();
  startGuestHeartbeat();
  try {
    await fetchGuestModels();
  } catch (error) {
    showError(error.message || 'Impossible de charger les modèles.');
  }
  renderAll();
}
async function checkGuestSession() {
  if (!GUEST_MODE) return;
  applyGuestUi();
  try {
    const data = await guestJson('/api/guest/me');
    if (!data.authenticated) {
      showGuestLogin(data.available === false
        ? 'L’accès invité est indisponible pour le moment.' : '');
      return;
    }
    await afterGuestLogin(data);
  } catch {
    showGuestLogin('Impossible de vérifier ton accès. Vérifie ta connexion puis recharge la page.');
  }
}

/* ---------------- Modèles ---------------- */
async function fetchModels(provider) {
  if (GUEST_MODE) return fetchGuestModels();
  const prov = provider || activeProvider;
  const info = providerInfo(prov);
  const key = getKey(prov);
  if (!key) {
    modelsByProvider[prov] = [];
    liveByProvider[prov] = false; errorByProvider[prov] = '';
    return false;
  }
  let res;
  try {
    res = await modelsRequest(info, key);
  } catch (e) {
    liveByProvider[prov] = false;
    errorByProvider[prov] = 'Connexion impossible pour ' + info.label + ' (réseau).';
    throw new Error(errorByProvider[prov]);
  }
  if (!res.ok) {
    liveByProvider[prov] = false;
    errorByProvider[prov] = errorMessage(res.status, await res.text().catch(() => ''), prov);
    throw new Error(errorByProvider[prov]);
  }
  const data = await res.json().catch(() => null);
  const raw = Array.isArray(data) ? data
    : (data && Array.isArray(data.data) ? data.data
      : (data && Array.isArray(data.models) ? data.models : []));
  const seen = new Set();
  const list = raw.map((m) => normalizeModel(m, prov))
    .filter((m) => m && !seen.has(m.id) && seen.add(m.id));
  if (!list.length) {
    liveByProvider[prov] = false;
    errorByProvider[prov] = 'Aucun modèle ' + info.label + ' pour le moment.';
    throw new Error(errorByProvider[prov]);
  }
  modelsByProvider[prov] = list;
  liveByProvider[prov] = !(data && data.source === 'fallback');
  errorByProvider[prov] = '';
  const conv = activeConv();
  const firstChat = list.find((model) => model.imageGeneration !== true) || list[0];
  // Migration Pro v19 : un ancien modèle absent du nouveau liste
  // n'est pas réutilisé en silence, l'utilisateur en choisit un nouveau.
  for (const item of conversations) {
    if (providerOf(item) === prov && item.model &&
        !list.some((model) => model.id === item.model)) item.model = '';
    const itemSide = ensureSide(item);
    if (itemSide.provider === prov && itemSide.model &&
        !list.some((model) => model.id === itemSide.model)) itemSide.model = '';
  }
  if (conv && providerOf(conv) === prov && !conv.model) conv.model = firstChat.id;
  if (conv) {
    const side = ensureSide(conv);
    if (side.provider === prov && !side.model) side.model = firstChat.id;
  }
  saveConversations();
  return true;
}

function renderModelList() {
  if (GUEST_MODE && !modelsFor(modalProvider).length &&
      !(modalProvider === 'pro' && guestProAuthorized())) {
    modalProvider = firstGuestAccess();
  }
  const prov = modalProvider;
  const info = providerInfo(prov);
  const list0 = modelsFor(prov);
  const q = ($('#model-search').value || '').toLowerCase();
  const fam = GUEST_MODE ? '' : $('#family-filter').value;
  const conv = activeConv();
  const current = modelTarget === 'side' && conv
    ? (sideProviderOf(conv) === prov ? ensureSide(conv).model : '')
    : (conv && providerOf(conv) === prov ? conv.model : '');
  document.querySelectorAll('[data-provider-tab]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.providerTab === prov);
  });
  renderAccessOptions();
  $('#model-source').textContent = list0.length
    ? list0.length + ' modèle' + (list0.length > 1 ? 's' : '')
    : (GUEST_MODE && prov === 'pro' && guestProAuthorized()
      ? guestProUnavailableMessage()
      : 'Aucun modèle pour le moment.');
  const sel = $('#family-filter');
  sel.hidden = GUEST_MODE;
  sel.disabled = GUEST_MODE;
  if (GUEST_MODE) {
    sel.value = '';
    sel.innerHTML = '<option value=""></option>';
  } else {
    const families = [...new Set(list0.map((m) => m.family))].sort();
    const keep = sel.value;
    sel.innerHTML = '<option value="">Toutes les familles</option>' +
      families.map((f) => '<option' + (f === keep ? ' selected' : '') + '>' + esc(f) + '</option>').join('');
  }
  const avail = { free: list0.some((m) => m.free),
    vision: list0.some((m) => m.vision === true),
    reasoning: list0.some((m) => m.reasoning === true),
    image: list0.some((m) => m.imageGeneration === true),
    files: list0.some((m) => m.files === true) };
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    const f = chip.dataset.filter;
    chip.style.display = (f === 'all' || avail[f]) ? '' : 'none';
  });
  if (modelFilter !== 'all' && !avail[modelFilter]) {
    modelFilter = 'all';
    document.querySelectorAll('[data-filter]').forEach((c) =>
      c.classList.toggle('active', c.dataset.filter === 'all'));
  }
  const items = list0.filter((m) => {
    if (q && !m.id.toLowerCase().includes(q) &&
        !displayModelId(m.id).toLowerCase().includes(q) &&
        !(m.label || '').toLowerCase().includes(q) &&
        (GUEST_MODE || !(m.family || '').toLowerCase().includes(q))) return false;
    if (fam && m.family !== fam) return false;
    if (modelFilter === 'free' && !m.free) return false;
    if (modelFilter === 'vision' && m.vision !== true) return false;
    if (modelFilter === 'reasoning' && m.reasoning !== true) return false;
    if (modelFilter === 'image' && m.imageGeneration !== true) return false;
    if (modelFilter === 'files' && m.files !== true) return false;
    return true;
  }).sort((a, b) => {
    // Recherche : correspondance exacte d'abord, puis préfixe, puis
    // regroupement par famille et nom (lisible avec 105 modèles).
    const score = (m) => {
      if (!q) return 0;
      const label = String(m.label || '').toLowerCase();
      if (label === q || m.id.toLowerCase() === q) return 0;
      if (label.startsWith(q)) return 1;
      return 2;
    };
    return score(a) - score(b) ||
      (GUEST_MODE ? 0 : String(a.family || '').localeCompare(String(b.family || ''), 'fr')) ||
      String(a.label || a.id).localeCompare(String(b.label || b.id), 'fr');
  });
  $('#model-list').innerHTML = items.length ? ''
    : '<p class="muted">' + (list0.length
      ? 'Aucun modèle ne correspond aux filtres.'
      : (GUEST_MODE
        ? (prov === 'pro' && guestProAuthorized()
          ? guestProUnavailableMessage()
          : 'Aucun modèle pour le moment.')
        : 'Aucun modèle pour le moment.')) + '</p>';
  for (const m of items) {
    const btn = document.createElement('button');
    btn.className = 'model-item' + (m.id === current ? ' selected' : '');
    const tags = [
      GUEST_MODE ? '' : m.family, m.ctx ? 'contexte ' + m.ctx : '',
      m.vision === true ? 'vision' : '', m.reasoning === true ? 'raisonnement' : '',
      m.imageGeneration === true ? 'génération d’image' : '',
      m.files === true ? 'fichiers ZIP' : '']
      .filter(Boolean).join(' · ');
    const imageBadge = (m.imageGeneration === true
      ? '<span class="badge image">Image</span> ' : '') +
      (m.files === true ? '<span class="badge files">Fichiers</span> ' : '');
    const price = imageBadge + (GUEST_MODE
      ? (m.free ? '<span class="badge free">gratuit</span>' : '')
      : (m.free
      ? '<span class="badge free">gratuit</span>'
      : (m.priceIn != null && m.priceOut != null
        ? '<span>' + m.priceIn + ' $ / ' + m.priceOut + ' $</span><br><span>par 1 M tokens</span>'
        : (m.priceIn != null ? '<span>' + m.priceIn + ' $ / 1 M entrée</span>' : ''))));
    btn.innerHTML = modelLogoHtml(m, prov, 'in-list') +
      '<span class="info"><span class="id">' + esc(displayModelId(m.id)) + '</span>' +
      '<span class="sub" style="display:block">' + esc(tags) +
      '</span></span>' +
      '<span class="price">' + price + '</span>';
    btn.addEventListener('click', () => {
      const c = ensureConv();
      const itemProv = prov;
      if (modelTarget === 'side') {
        const side = ensureSide(c);
        side.provider = itemProv; side.model = m.id;
      } else {
        const oldProv = providerOf(c);
        if ((oldProv !== itemProv || (c.model && c.model !== m.id)) &&
            c.messages.some((x) => x.role !== 'notice')) {
          c.messages.push({ role: 'notice', content: 'Changement de modèle  ' +
              providerInfo(oldProv).label + ' · ' + (c.model ? displayModelId(c.model) : '—') + '  →  ' +
              info.label + ' · ' + displayModelId(m.id) });
        }
        c.provider = itemProv; c.model = m.id;
        activeProvider = itemProv; localStorage.setItem(LS_PROVIDER, itemProv);
      }
      c.updatedAt = Date.now();
      saveConversations(); renderModelButton(); renderMessages(); renderModelList(); renderConvList();      closeModal('#model-modal');
    });
    $('#model-list').appendChild(btn);
  }
}

/* ---------------- Clé API ---------------- */
function keyEls(provider) {
  if (provider === 'pro') return { input: $('#pro-key-input'), status: $('#pro-key-status') };
  if (provider === 'max') return { input: $('#max-key-input'), status: $('#max-key-status') };
  return { input: $('#key-input'), status: $('#key-status') };
}
function renderKeyStatus() {
  for (const prov of Object.keys(PROVIDERS)) {
    const { input, status } = keyEls(prov);
    if (!input || !status) continue;
    const has = !!getKey(prov);
    status.textContent = has ? 'Enregistrée ✓'
      : (prov === 'pro' && proKeyMigrationNeeded ? 'Colle ta nouvelle clé Cartel Pro.' : '');
    input.value = '';
    input.placeholder = has ? '••••••••••••' : 'Colle ta clé ici';
  }
}
async function testKey(key, provider) {
  const prov = provider || activeProvider;
  const info = providerInfo(prov);
  let res;
  try {
    res = await modelsRequest(info, key);
  } catch (e) {
    throw new Error('Connexion impossible pour ' + info.label + ' (réseau). Vérifie ta connexion puis réessaie.');
  }
  if (!res.ok) throw new Error(errorMessage(res.status, await res.text().catch(() => ''), prov));
  const data = await res.json().catch(() => null);
  const raw = Array.isArray(data) ? data
    : (data && Array.isArray(data.data) ? data.data
      : (data && Array.isArray(data.models) ? data.models : []));
  return raw.map((m) => normalizeModel(m, prov)).filter(Boolean).length;
}

/* ---------------- Génération (streaming SSE) ---------------- */
function errorMessage(status, bodyText, provider) {
  const info = providerInfo(provider || activeProvider);
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    detail = (j.error && (j.error.message || j.error)) || j.message || '';
    if (typeof detail !== 'string') detail = '';
  } catch { detail = ''; }
  // Erreurs simples en français.
  if (detail) return detail.slice(0, 320);
  if (GUEST_MODE) {
    if (status === 401) return 'Ta session invité a expiré ou a été révoquée. Entre à nouveau le code d’accès.';
    if (status === 403) return 'Cette demande n’est pas autorisée pour ton accès invité.';
    if (status === 429) return 'Limite atteinte pour ton accès invité. Réessaie plus tard.';
    if (status >= 500) return 'Service de discussion indisponible pour le moment. Réessaie dans un moment.';
    return 'La demande a été refusée (' + status + '). Vérifie le modèle choisi puis réessaie.';
  }
  if (status === 400) return info.label + ' : demande refusée. Choisis un autre modèle.';
  if (status === 401) return info.label + ' : accès refusé. Vérifie les réglages.';
  if (status === 402) return info.label + ' : crédit insuffisant. Choisis un autre modèle.';
  if (status === 403) return info.label + ' : modèle indisponible. Choisis un autre modèle.';
  if (status === 404) return info.label + ' : modèle introuvable. Choisis un autre modèle.';
  if (status === 413) return 'Message trop volumineux. Raccourcis la conversation ou l’image.';
  if (status === 429) return info.label + ' : limite atteinte. Réessaie dans un moment.';
  if (status === 504) return info.label + ' : délai dépassé. Réessaie.';
  if (status >= 500) return info.label + ' est temporairement indisponible.';
  return info.label + ' : une erreur est survenue. Réessaie.';
}

function buildPayload(conv) {
  const messages = [];
  if (conv.system && conv.system.trim()) messages.push({ role: 'system', content: conv.system.trim() });
  for (const m of conv.messages) {
    if (m.role === 'user' && m.image) {
      messages.push({ role: 'user', content: [
        { type: 'text', text: m.content || 'Décris cette image.' },
        { type: 'image_url', image_url: { url: m.image } },
      ] });
    } else if (m.content && !m.generatedImage &&
        (m.role === 'user' || m.role === 'assistant')) {
      messages.push({ role: m.role, content: m.content });
    }
  }
  const payload = { model: conv.model, messages, stream: true };
  // Cartel Pro : temperature documentée ; aucun effort envoyé, car
  // aucun réglage d'effort n'est documenté.
  if (typeof conv.temperature === 'number') {
    payload.temperature = conv.temperature;
  }
  if (conv.maxTokens) payload.max_tokens = Number(conv.maxTokens);
  if (providerOf(conv) !== 'pro' && conv.reasoningEffort) {
    payload.reasoning_effort = conv.reasoningEffort;
  }
  return payload;
}

async function generate() {
  const conv = activeConv();
  if (!conv || streaming) return;
  const prov = providerOf(conv);
  const info = providerInfo(prov);
  const key = getKey(prov);
  if (!GUEST_MODE && !key) {
    showError(info.label + ' : ajoute ta clé dans Réglages.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  if (!conv.model) {
    showError(GUEST_MODE
      ? 'Choisis d’abord un modèle autorisé dans le sélecteur.'
      : 'Choisis d’abord un modèle ' + info.label + '.');
    modalProvider = prov; modelTarget = 'main';
    openModal('#model-modal'); renderModelList();
    return;
  }
  hideError();
  streaming = true;
  abortCtrl = new AbortController();
  $('#btn-send').hidden = true; $('#btn-stop').hidden = false;

  const assistant = { role: 'assistant', content: '', reasoning: '', provider: prov, model: conv.model };
  conv.messages.push(assistant);
  renderMessages();
  const bubbleEl = () => {
    const els = document.querySelectorAll('#messages .msg.assistant .body');
    return els[els.length - 1];
  };
  const paint = () => {
    const el = bubbleEl(); if (!el) return;
    el.innerHTML = (assistant.content
        ? contentWithReasoning(assistant, true)
        : reasoningHtml(assistant.reasoning, true) +
          '<span class="typing" aria-label="Le modèle réfléchit"><i></i><i></i><i></i></span>') +
      '<div class="msg-meta">' + metaBadges(assistant) +
      '<span class="meta-badge">génération…</span></div>';
    scrollBottom();
  };
  paint();

  let attempt = 0;
  let payload = buildPayload({ ...conv, messages: conv.messages.slice(0, -1) });
  try {
    for (;;) {
      attempt++;
      let res;
      try {
        res = await chatRequest(info, key, payload, abortCtrl.signal);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (attempt < 3) { await sleep(700 * attempt); continue; }
        throw new Error('Connexion impossible pour ' + info.label + ' (réseau). Vérifie ta connexion puis réessaie.');
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        // Backoff seulement sur erreurs transitoires documentées.
        if (!GUEST_MODE && [429, 502, 503, 504].includes(res.status) && attempt < 3 && !assistant.content) {
          await sleep(900 * attempt); continue;
        }
        throw new Error(errorMessage(res.status, txt, prov));
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.body || ctype.includes('application/json')) { // repli non-streaming
        const data = await res.json();
        const msg = data.choices && data.choices[0] && data.choices[0].message;
        assistant.content = extractContent(msg && msg.content);
        assistant.reasoning = (msg && (msg.reasoning_content || msg.reasoning)) || '';
        if (data.usage) assistant.usage = normUsage(data.usage);
        break;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n');
        buffer = parts.pop();
        for (const line of parts) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const data = t.slice(5).trim();
          if (data === '[DONE]') continue;
          let json; try { json = JSON.parse(data); } catch { continue; }
          if (json.usage) assistant.usage = normUsage(json.usage);
          const delta = json.choices && json.choices[0] && json.choices[0].delta;
          if (!delta) continue;
          if (delta.reasoning_content || delta.reasoning) assistant.reasoning += (delta.reasoning_content || delta.reasoning);
          if (delta.content) assistant.content += delta.content;
          paint();
        }
      }
      break;
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      assistant.content = assistant.content || '_(génération arrêtée)_';
    } else {
      conv.messages = conv.messages.filter((m) => m !== assistant);
      saveConversations(); renderMessages();
      showError(e.message || 'Erreur inconnue pendant la génération.', () => generate());
      finishStreaming();
      return;
    }
  }

  // Coût estimé
  const meta = modelMeta(assistant.model, assistant.provider);
  if (assistant.usage && meta.priceIn != null && meta.priceOut != null) {
    assistant.cost = (assistant.usage.prompt * meta.priceIn + assistant.usage.completion * meta.priceOut) / 1e6;
    sessionTokens += assistant.usage.total; sessionCost += assistant.cost;
  } else if (assistant.usage) {
    sessionTokens += assistant.usage.total;
  }
  conv.updatedAt = Date.now();
  saveConversations(); renderMessages(); renderSession(); renderWelcome();
  if (GUEST_MODE) guestHeartbeat();
  finishStreaming();
}
function normUsage(u) {
  return {
    prompt: u.prompt_tokens || 0,
    completion: u.completion_tokens || 0,
    total: u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0)),
  };
}
function finishStreaming() {
  streaming = false; abortCtrl = null;
  $('#btn-send').hidden = false; $('#btn-stop').hidden = true;
}

function sendMessage() {
  if (streaming) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !attachedImage) return;
  const conv = ensureConv();
  if (projectModeMain) {
    const prompt = text || (attachedProjectFiles.length ? 'Modifie ce projet.' : '');
    if (!prompt) { showError('Décris le projet à créer ou joins des fichiers.'); return; }
    if (attachedImage) {
      showError('Retire l’image jointe : le projet part de ta description et de tes fichiers.');
      return;
    }
    const files = attachedProjectFiles.slice();
    conv.messages.push({ role: 'user', content: prompt, image: null,
      projectPrompt: true, projectInputFiles: files.map((file) => file.path) });
    if (conv.title === 'Nouvelle conversation') conv.title = prompt.slice(0, 60);
    conv.updatedAt = Date.now();
    input.value = ''; autoGrow(input);
    clearProjectAttachment(false);
    saveConversations(); renderAll();
    generateProjectMain(prompt, files);
    return;
  }
  if (imageModeMain) {
    if (!text) { showError('Décris l’image à générer.'); return; }
    if (attachedImage) {
      showError('Retire l’image jointe : la génération part de ta description.');
      return;
    }
    conv.messages.push({ role: 'user', content: text, image: null, imagePrompt: true });
    if (conv.title === 'Nouvelle conversation') conv.title = text.slice(0, 60);
    conv.updatedAt = Date.now();
    input.value = ''; autoGrow(input);
    saveConversations(); renderAll();
    generateImageMain(text);
    return;
  }
  const meta = modelMeta(conv.model, providerOf(conv));
  if (attachedImage && meta.vision === false) {
    showError('Le modèle ' + displayModelId(conv.model) + ' ne semble pas accepter les images. Choisis un modèle « vision » dans le sélecteur.');
    return;
  }
  conv.messages.push({ role: 'user', content: text, image: attachedImage });
  if (conv.title === 'Nouvelle conversation' && text) conv.title = text.slice(0, 60);
  conv.updatedAt = Date.now();
  input.value = ''; autoGrow(input);
  clearAttachment();
  saveConversations(); renderAll();
  generate();
}

/* ---------------- Pièce jointe image ---------------- */
function clearAttachment() {
  attachedImage = null;
  $('#attach-preview').hidden = true;
  $('#attach-preview').innerHTML = '';
  $('#file-input').value = '';
  renderProjectAttachment(false);
}

/* ---------------- Export ---------------- */
function exportConversation(convArg) {
  const conv = convArg || activeConv();
  if (!conv || !conv.messages.length) { showError('Rien à exporter : cette conversation est vide.'); return; }
  let md = '# ' + conv.title + '\n\nExporté le ' + new Date().toLocaleString('fr-FR') + '\n';
  for (const m of conv.messages) {
    if (m.role === 'notice') { md += '\n_' + migrateNotice(m.content) + '_\n'; continue; }
    md += '\n## ' + (m.role === 'user' ? 'Toi' : 'Cartel AI' + (m.model ? ' · ' + (!GUEST_MODE && m.provider ? providerInfo(m.provider).label + ' · ' : '') + displayModelId(m.model) : '')) + '\n\n';
    if (m.image) md += '_(image jointe)_\n\n';
    if (m.projectName) md += '_(projet ZIP : ' +
      (m.projectFileName || m.projectName + '.zip') + ', ' +
      (Array.isArray(m.projectFiles) ? m.projectFiles.length : 0) + ' fichiers)_\n\n';
    if (m.generatedImage) md += '_(image générée' +
      (m.imagePrompt ? ' : ' + m.imagePrompt : '') + ')_\n\n';
    if (m.reasoning) md += '<details><summary>Raisonnement</summary>\n\n' + m.reasoning + '\n\n</details>\n\n';
    md += (m.content || '') + '\n';
    if (m.usage) md += '\n_' + fmtInt(m.usage.total) + ' tokens' +
      (typeof m.cost === 'number' ? ' · ≈ ' + fmtCost(m.cost) : '') + '_\n';
  }
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = conv.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}


/* ---------------- Chat latéral ---------------- */
function renderSide() {
  const conv = activeConv();
  const box = $('#side-messages');
  if (!box) return;
  const side = conv ? ensureSide(conv) : { messages: [] };
  if (!side.messages.length) {
    box.innerHTML = '<div class="side-empty"><span class="bubble-ico" aria-hidden="true">' +
      '<svg width="54" height="54" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z"/><circle cx="8" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="17" cy="11.5" r="1" fill="currentColor" stroke="none"/></svg></span>' +
      '<p>Posez une question pour explorer<br>le contexte de cette session.</p></div>';
    return;
  }
  box.innerHTML = side.messages.map((m) => m.role === 'user'
    ? '<div class="side-msg user">' +
      (m.image ? '<img class="attached" src="' + m.image + '" alt="Image jointe" style="max-width:220px;max-height:180px;border-radius:11px;display:block;margin-bottom:7px">' : '') +
      esc(m.content || '').replace(/\n/g, '<br>') + userProjectFilesHtml(m) + '</div>'
    : '<div class="side-msg assistant">' +
      (projectCardHtml(m, side.messages.indexOf(m), true) || (m.imageGenerating
        ? '<div class="image-progress" role="status"><span class="typing"><i></i><i></i><i></i></span><span>Génération de l’image…</span></div>'
        : (m.generatedImage
          ? '<img class="generated-image" src="' + m.generatedImage + '" alt="Image générée">' +
            '<div class="image-actions"><button data-side-mact="download-image" data-idx="' +
            side.messages.indexOf(m) + '">Télécharger</button>' +
            '<button data-side-mact="regen-image" data-idx="' +
            side.messages.indexOf(m) + '">Régénérer</button></div>'
          : contentWithReasoning(m)))) +
      '<div class="side-meta">' + metaBadges(m) + '</div></div>').join('');
  document.querySelectorAll('[data-side-mact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = activeConv(); if (!c || sideStreaming) return;
      const idx = Number(btn.dataset.idx);
      const message = ensureSide(c).messages[idx]; if (!message) return;
      if (btn.dataset.sideMact === 'download-project') downloadProject(message);
      else if (btn.dataset.sideMact === 'regen-project') regenerateSideProject(idx);
      else if (btn.dataset.sideMact === 'download-image') downloadGeneratedImage(message);
      else if (btn.dataset.sideMact === 'regen-image') regenerateSideImage(idx);
    });
  });
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}
function showSideError(text, retryFn) {
  const b = $('#side-error');
  b.innerHTML = '<span style="flex:1">' + esc(text) + '</span>' +
    (retryFn ? '<button class="btn-ghost small" id="side-err-retry">Réessayer</button>' : '') +
    '<button class="btn-ghost small" id="side-err-close">Fermer</button>';
  b.hidden = false;
  $('#side-err-close').addEventListener('click', () => { b.hidden = true; });
  if (retryFn) $('#side-err-retry').addEventListener('click', () => { b.hidden = true; retryFn(); });
}
function sideContextMessages(conv) {
  const main = conv.messages.filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-24)
    .map((m) => (m.role === 'user' ? 'Utilisateur : ' : 'Assistant' +
      (m.model ? ' (' + displayModelId(m.model) + ')' : '') + ' : ') +
      String(m.generatedImage ? '[image générée : ' + (m.imagePrompt || '') + ']'
        : (m.content || '')).slice(0, 4000))
    .join('\n\n');
  const system = 'Tu es le chat latéral de Cartel AI. Réponds en français aux questions sur la ' +
    'conversation principale ci-dessous et son contexte. Sois précis et concis. Si la réponse ' +
    "n'est pas dans le contexte, dis-le clairement.\n\n--- Conversation principale : " +
    conv.title + ' ---\n' + (main || '(conversation principale encore vide)');
  const msgs = [{ role: 'system', content: system }];
  for (const m of ensureSide(conv).messages) {
    if (m.role === 'user' && m.image) {
      msgs.push({ role: 'user', content: [
        { type: 'text', text: m.content || 'Décris cette image.' },
        { type: 'image_url', image_url: { url: m.image } },
      ] });
    } else if (m.content && !m.generatedImage &&
        (m.role === 'user' || m.role === 'assistant')) {
      msgs.push({ role: m.role, content: m.content });
    }
  }
  return msgs;
}
async function generateSide() {
  const conv = activeConv();
  if (!conv || sideStreaming) return;
  const side = ensureSide(conv);
  const prov = side.provider;
  const info = providerInfo(prov);
  const key = getKey(prov);
  if (!GUEST_MODE && !key) {
    showSideError(info.label + ' : ajoute ta clé dans Réglages.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  if (!side.model) {
    showSideError(GUEST_MODE
      ? 'Choisis d’abord un modèle autorisé pour le chat latéral.'
      : 'Choisis d’abord un modèle ' + info.label + ' pour le chat latéral.');
    modalProvider = prov; modelTarget = 'side';
    openModal('#model-modal'); renderModelList();
    return;
  }
  $('#side-error').hidden = true;
  sideStreaming = true;
  sideAbortCtrl = new AbortController();
  $('#side-send').hidden = true; $('#side-stop').hidden = false;
  const assistant = { role: 'assistant', content: '', reasoning: '', provider: prov, model: side.model };
  side.messages.push(assistant);
  renderSide();
  const paint = () => {
    const els = document.querySelectorAll('#side-messages .side-msg.assistant');
    const el = els[els.length - 1]; if (!el) return;
    el.innerHTML = (assistant.content
        ? contentWithReasoning(assistant, true)
        : reasoningHtml(assistant.reasoning, true) +
          '<span class="typing" aria-label="Le modèle réfléchit"><i></i><i></i><i></i></span>') +
      '<div class="side-meta">' + metaBadges(assistant) + '</div>';
    const box = $('#side-messages'); box.scrollTop = box.scrollHeight;
  };
  paint();
  let payload = { model: side.model, stream: true,
    messages: sideContextMessages({ ...conv, side: { ...side, messages: side.messages.slice(0, -1) } }) };
  if (typeof conv.temperature === 'number') {
    payload.temperature = conv.temperature;
  }
  if (prov !== 'pro') {
    payload.reasoning_effort = side.effort === 'ultra' ? 'high' : (side.effort || 'high');
  }
  let attempt = 0;
  try {
    for (;;) {
      attempt++;
      let res;
      try {
        res = await chatRequest(info, key, payload, sideAbortCtrl.signal);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (attempt < 3) { await sleep(700 * attempt); continue; }
        throw new Error('Connexion impossible pour ' + info.label + ' (réseau). Vérifie ta connexion puis réessaie.');
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        // Backoff seulement sur erreurs transitoires documentées.
        if (!GUEST_MODE && [429, 502, 503, 504].includes(res.status) && attempt < 3 && !assistant.content) {
          await sleep(900 * attempt); continue;
        }
        throw new Error(errorMessage(res.status, txt, prov));
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.body || ctype.includes('application/json')) {
        const data = await res.json();
        const msg = data.choices && data.choices[0] && data.choices[0].message;
        assistant.content = extractContent(msg && msg.content);
        assistant.reasoning = (msg && (msg.reasoning_content || msg.reasoning)) || '';
        if (data.usage) assistant.usage = normUsage(data.usage);
        break;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n');
        buffer = parts.pop();
        for (const line of parts) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const data = t.slice(5).trim();
          if (data === '[DONE]') continue;
          let json; try { json = JSON.parse(data); } catch { continue; }
          if (json.usage) assistant.usage = normUsage(json.usage);
          const delta = json.choices && json.choices[0] && json.choices[0].delta;
          if (!delta) continue;
          if (delta.reasoning_content || delta.reasoning) assistant.reasoning += (delta.reasoning_content || delta.reasoning);
          if (delta.content) assistant.content += delta.content;
          paint();
        }
      }
      break;
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      assistant.content = assistant.content || '_(génération arrêtée)_';
    } else {
      side.messages = side.messages.filter((m) => m !== assistant);
      saveConversations(); renderSide();
      showSideError(e.message || 'Erreur inconnue pendant la génération latérale.', () => generateSide());
      finishSideStreaming();
      return;
    }
  }
  const meta = modelMeta(assistant.model, assistant.provider);
  if (assistant.usage && meta.priceIn != null && meta.priceOut != null) {
    assistant.cost = (assistant.usage.prompt * meta.priceIn + assistant.usage.completion * meta.priceOut) / 1e6;
    sessionTokens += assistant.usage.total; sessionCost += assistant.cost;
  } else if (assistant.usage) {
    sessionTokens += assistant.usage.total;
  }
  saveConversations(); renderSide(); renderSession();
  if (GUEST_MODE) guestHeartbeat();
  finishSideStreaming();
}
function finishSideStreaming() {
  sideStreaming = false; sideAbortCtrl = null;
  $('#side-send').hidden = false; $('#side-stop').hidden = true;
}
function sendSideMessage() {
  if (sideStreaming) return;
  const input = $('#side-input');
  const text = input.value.trim();
  if (!text && !sideAttachedImage) return;
  const conv = ensureConv();
  if (projectModeSide) {
    const prompt = text || (sideAttachedProjectFiles.length ? 'Modifie ce projet.' : '');
    if (!prompt) { showSideError('Décris le projet à créer ou joins des fichiers.'); return; }
    if (sideAttachedImage) {
      showSideError('Retire l’image jointe : le projet part de ta description et de tes fichiers.');
      return;
    }
    const files = sideAttachedProjectFiles.slice();
    ensureSide(conv).messages.push({ role: 'user', content: prompt, image: null,
      projectPrompt: true, projectInputFiles: files.map((file) => file.path) });
    input.value = ''; autoGrow(input);
    clearProjectAttachment(true);
    saveConversations(); renderSide();
    generateProjectSide(prompt, files);
    return;
  }
  if (imageModeSide) {
    if (!text) { showSideError('Décris l’image à générer.'); return; }
    if (sideAttachedImage) {
      showSideError('Retire l’image jointe : la génération part de ta description.');
      return;
    }
    ensureSide(conv).messages.push({ role: 'user', content: text, image: null, imagePrompt: true });
    input.value = ''; autoGrow(input);
    saveConversations(); renderSide();
    generateImageSide(text);
    return;
  }
  const meta = modelMeta(ensureSide(conv).model, sideProviderOf(conv));
  if (sideAttachedImage && meta.vision === false) {
    showSideError('Le modèle latéral ' + displayModelId(ensureSide(conv).model) + ' ne semble pas accepter les images. Choisis un modèle « vision ».');
    return;
  }
  ensureSide(conv).messages.push({ role: 'user', content: text, image: sideAttachedImage });
  input.value = ''; autoGrow(input);
  sideAttachedImage = null;
  const sp = $('#side-attach-preview'); sp.hidden = true; sp.innerHTML = '';
  $('#side-file-input').value = '';
  saveConversations(); renderSide();
  generateSide();
}


/* ---------------- Génération d'image v17 ---------------- */
function fillImageSizes(select, meta) {
  if (!select) return;
  const sizes = meta && Array.isArray(meta.imageSizes) ? meta.imageSizes : [];
  const keep = select.value;
  select.innerHTML = '<option value="">Auto</option>' + sizes.map((size) =>
    '<option value="' + esc(size) + '">' + esc(size) + '</option>').join('');
  select.value = sizes.includes(keep) ? keep : '';
}
function renderImageMode() {
  const conv = activeConv();
  const mainMeta = conv ? modelMeta(conv.model, providerOf(conv)) : null;
  const side = conv ? ensureSide(conv) : null;
  const sideMeta = side ? modelMeta(side.model, side.provider) : null;
  const mainBtn = $('#btn-image-mode');
  const sideBtn = $('#side-btn-image-mode');
  if (mainBtn) {
    mainBtn.classList.toggle('active', imageModeMain);
    mainBtn.setAttribute('aria-pressed', imageModeMain ? 'true' : 'false');
    mainBtn.title = imageModeMain
      ? (mainMeta && mainMeta.imageGeneration === true
        ? 'Mode image actif : décris l’image puis envoie'
        : 'Mode image actif : choisis un modèle avec le badge Image')
      : 'Générer une image';
  }
  if (sideBtn) {
    sideBtn.classList.toggle('active', imageModeSide);
    sideBtn.setAttribute('aria-pressed', imageModeSide ? 'true' : 'false');
    sideBtn.title = imageModeSide
      ? (sideMeta && sideMeta.imageGeneration === true
        ? 'Mode image actif : décris l’image puis envoie'
        : 'Mode image actif : choisis un modèle avec le badge Image')
      : 'Générer une image';
  }
  const mainComposer = $('#composer');
  const sideComposer = $('#side-composer');
  if (mainComposer) mainComposer.classList.toggle('image-mode-active', imageModeMain);
  if (sideComposer) sideComposer.classList.toggle('image-mode-active', imageModeSide);
  const mainWrap = $('#image-size-wrap');
  const sideWrap = $('#side-image-size-wrap');
  if (mainWrap) mainWrap.hidden = !imageModeMain;
  if (sideWrap) sideWrap.hidden = !imageModeSide;
  fillImageSizes($('#image-size'), mainMeta);
  fillImageSizes($('#side-image-size'), sideMeta);
  const mainProjectBtn = $('#btn-project-mode');
  const sideProjectBtn = $('#side-btn-project-mode');
  if (mainProjectBtn) {
    mainProjectBtn.classList.toggle('active', projectModeMain);
    mainProjectBtn.setAttribute('aria-pressed', projectModeMain ? 'true' : 'false');
    mainProjectBtn.title = projectModeMain
      ? 'Mode projet ZIP actif : décris le projet, joins des fichiers si besoin, puis envoie'
      : 'Créer ou modifier un projet ZIP';
  }
  if (sideProjectBtn) {
    sideProjectBtn.classList.toggle('active', projectModeSide);
    sideProjectBtn.setAttribute('aria-pressed', projectModeSide ? 'true' : 'false');
    sideProjectBtn.title = projectModeSide
      ? 'Mode projet ZIP actif : décris le projet, joins des fichiers si besoin, puis envoie'
      : 'Créer ou modifier un projet ZIP';
  }
  if (mainComposer) mainComposer.classList.toggle('project-mode-active', projectModeMain);
  if (sideComposer) sideComposer.classList.toggle('project-mode-active', projectModeSide);
  const input = $('#input');
  if (input) input.placeholder = projectModeMain
    ? 'Décris le projet complet ou la modification…'
    : (imageModeMain ? 'Décris l’image à générer…' : 'Écris ton message…');
  const sideInput = $('#side-input');
  if (sideInput) sideInput.placeholder = projectModeSide
    ? 'Décris le projet complet ou la modification…'
    : (imageModeSide ? 'Décris l’image à générer…' : 'Pose une question');
}
function openImageModelPicker(target, provider) {
  modalProvider = provider;
  modelTarget = target;
  modelFilter = 'image';
  document.querySelectorAll('[data-filter]').forEach((chip) =>
    chip.classList.toggle('active', chip.dataset.filter === 'image'));
  openModal('#model-modal');
  renderModelList();
}
function downloadGeneratedImage(message) {
  if (!message || !message.generatedImage) return;
  const mime = /^data:(image\/[a-z+.-]+);/i.exec(message.generatedImage);
  const ext = mime && mime[1].includes('jpeg') ? 'jpg'
    : (mime ? mime[1].split('/')[1].replace('svg+xml', 'svg') : 'png');
  const a = document.createElement('a');
  a.href = message.generatedImage;
  a.download = 'cartel-ai-image.' + ext;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function compressGeneratedImage(dataUrl) {
  if (!dataUrl || dataUrl.length <= 1500000) return Promise.resolve(dataUrl);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const render = (maxSide, quality) => {
          const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL('image/jpeg', quality);
        };
        let out = render(1024, 0.82);
        if (out.length > 2500000) out = render(768, 0.72);
        resolve(out.length < dataUrl.length ? out : dataUrl);
      } catch { resolve(dataUrl); }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
async function requestGeneratedImage(provider, model, prompt, size, signal) {
  const info = providerInfo(provider);
  const key = getKey(provider);
  let res;
  try {
    res = await imageRequest(info, key,
      { model, prompt, ...(size ? { size } : {}) }, signal);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Connexion impossible pour ' + info.label +
      ' (réseau). Vérifie ta connexion puis réessaie.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(errorMessage(res.status, JSON.stringify(data || {}), provider));
  }
  if (!data || typeof data.image !== 'string' ||
      !/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(data.image)) {
    throw new Error('Aucune image reçue. Réessaie.');
  }
  return compressGeneratedImage(data.image);
}
async function generateImageMain(prompt, existingAssistant) {
  const conv = activeConv();
  if (!conv || streaming) return;
  const prov = providerOf(conv);
  const info = providerInfo(prov);
  if (!GUEST_MODE && !getKey(prov)) {
    showError(info.label + ' : ajoute ta clé dans Réglages.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  const meta = modelMeta(conv.model, prov);
  if (!conv.model || meta.imageGeneration !== true) {
    showError(prov === 'max'
      ? 'La génération d’image n’est pas encore disponible sur Cartel Max. Choisis un modèle Image sur Standard ou Pro.'
      : 'Ce modèle ne génère pas d’images. Choisis un modèle avec le badge Image.');
    openImageModelPicker('main', prov);
    return;
  }
  hideError();
  streaming = true;
  abortCtrl = new AbortController();
  $('#btn-send').hidden = true; $('#btn-stop').hidden = false;
  const assistant = existingAssistant || {
    role: 'assistant', content: '', reasoning: '', provider: prov,
    model: conv.model, imagePrompt: prompt,
  };
  const previousImage = assistant.generatedImage || null;
  assistant.provider = prov;
  assistant.model = conv.model;
  assistant.imagePrompt = prompt;
  assistant.imageGenerating = true;
  delete assistant.generatedImage;
  if (!existingAssistant) conv.messages.push(assistant);
  renderMessages();
  try {
    const size = $('#image-size') ? $('#image-size').value : '';
    assistant.generatedImage = await requestGeneratedImage(
      prov, conv.model, prompt, size, abortCtrl.signal);
    assistant.content = '';
    conv.updatedAt = Date.now();
  } catch (e) {
    if (existingAssistant && previousImage) assistant.generatedImage = previousImage;
    else conv.messages = conv.messages.filter((m) => m !== assistant);
    assistant.imageGenerating = false;
    saveConversations(); renderMessages();
    if (e.name !== 'AbortError') {
      showError(e.message || 'Génération d’image impossible. Réessaie.',
        () => generateImageMain(prompt, existingAssistant));
    }
    finishStreaming();
    return;
  }
  assistant.imageGenerating = false;
  saveConversations(); renderMessages(); renderWelcome();
  if (GUEST_MODE) guestHeartbeat();
  finishStreaming();
}
function regenerateMainImage(idx) {
  const conv = activeConv();
  if (!conv || streaming) return;
  const assistant = conv.messages[idx];
  if (!assistant) return;
  let prompt = assistant.imagePrompt || '';
  if (!prompt) {
    for (let i = idx - 1; i >= 0; i--) {
      if (conv.messages[i].role === 'user') { prompt = conv.messages[i].content || ''; break; }
    }
  }
  if (!prompt) { showError('Description de l’image introuvable.'); return; }
  if (assistant.provider && assistant.model) {
    conv.provider = assistant.provider;
    conv.model = assistant.model;
    activeProvider = assistant.provider;
    renderModelButton();
  }
  generateImageMain(prompt, assistant);
}
async function generateImageSide(prompt, existingAssistant) {
  const conv = activeConv();
  if (!conv || sideStreaming) return;
  const side = ensureSide(conv);
  const prov = side.provider;
  const info = providerInfo(prov);
  if (!GUEST_MODE && !getKey(prov)) {
    showSideError(info.label + ' : ajoute ta clé dans Réglages.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  const meta = modelMeta(side.model, prov);
  if (!side.model || meta.imageGeneration !== true) {
    showSideError(prov === 'max'
      ? 'La génération d’image n’est pas encore disponible sur Cartel Max. Choisis un modèle Image sur Standard ou Pro.'
      : 'Ce modèle ne génère pas d’images. Choisis un modèle avec le badge Image.');
    openImageModelPicker('side', prov);
    return;
  }
  $('#side-error').hidden = true;
  sideStreaming = true;
  sideAbortCtrl = new AbortController();
  $('#side-send').hidden = true; $('#side-stop').hidden = false;
  const assistant = existingAssistant || {
    role: 'assistant', content: '', reasoning: '', provider: prov,
    model: side.model, imagePrompt: prompt,
  };
  const previousImage = assistant.generatedImage || null;
  assistant.provider = prov;
  assistant.model = side.model;
  assistant.imagePrompt = prompt;
  assistant.imageGenerating = true;
  delete assistant.generatedImage;
  if (!existingAssistant) side.messages.push(assistant);
  renderSide();
  try {
    const size = $('#side-image-size') ? $('#side-image-size').value : '';
    assistant.generatedImage = await requestGeneratedImage(
      prov, side.model, prompt, size, sideAbortCtrl.signal);
    assistant.content = '';
  } catch (e) {
    if (existingAssistant && previousImage) assistant.generatedImage = previousImage;
    else side.messages = side.messages.filter((m) => m !== assistant);
    assistant.imageGenerating = false;
    saveConversations(); renderSide();
    if (e.name !== 'AbortError') {
      showSideError(e.message || 'Génération d’image impossible. Réessaie.',
        () => generateImageSide(prompt, existingAssistant));
    }
    finishSideStreaming();
    return;
  }
  assistant.imageGenerating = false;
  saveConversations(); renderSide();
  if (GUEST_MODE) guestHeartbeat();
  finishSideStreaming();
}
function regenerateSideImage(idx) {
  const conv = activeConv();
  if (!conv || sideStreaming) return;
  const side = ensureSide(conv);
  const assistant = side.messages[idx];
  if (!assistant) return;
  let prompt = assistant.imagePrompt || '';
  if (!prompt) {
    for (let i = idx - 1; i >= 0; i--) {
      if (side.messages[i].role === 'user') { prompt = side.messages[i].content || ''; break; }
    }
  }
  if (!prompt) { showSideError('Description de l’image introuvable.'); return; }
  if (assistant.provider && assistant.model) {
    side.provider = assistant.provider;
    side.model = assistant.model;
    renderModelButton();
  }
  generateImageSide(prompt, assistant);
}


/* ---------------- Projets ZIP v18 ---------------- */
const PROJECT_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.html', '.htm', '.css',
  '.scss', '.sass', '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.py', '.rb', '.php', '.java', '.kt', '.kts', '.swift', '.go', '.rs',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.sh', '.bash', '.zsh', '.ps1',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.env.example',
  '.xml', '.svg', '.sql', '.csv', '.tsv', '.gitignore', '.dockerignore',
  '.editorconfig', '.npmrc', '.nvmrc', '.prettierrc', '.eslintrc',
]);
function projectExtension(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.env.example')) return '.env.example';
  const base = lower.split('/').pop();
  if (['dockerfile', 'makefile', 'license', 'readme', 'procfile', 'gemfile',
    'rakefile', 'vagrantfile'].includes(base)) return '.txt';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}
function validateProjectPathClient(rawPath) {
  let name = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!name || name.length > 220) return null;
  if (name.startsWith('/') || name.startsWith('~') || /^[A-Za-z]:/.test(name)) return null;
  if (/[\0-\x1f\x7f]/.test(name)) return null;
  const parts = name.split('/');
  if (parts.length > 10) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
    if (part.length > 100 || /[<>:"|?*]/.test(part)) return null;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(part)) return null;
  }
  name = parts.join('/');
  return PROJECT_TEXT_EXTENSIONS.has(projectExtension(name)) ? name : null;
}
function validateAttachedProjectFiles(files) {
  if (files.length > 80) throw new Error('Trop de fichiers : 80 maximum.');
  const seen = new Set();
  let total = 0;
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (seen.has(key)) throw new Error('Fichier en double : ' + file.path);
    seen.add(key);
    const bytes = new TextEncoder().encode(file.content).length;
    if (bytes > 512 * 1024) throw new Error('Fichier trop volumineux : ' + file.path);
    total += bytes;
    if (total > 2 * 1024 * 1024) throw new Error('Projet joint trop volumineux : 2 Mo maximum.');
    file.size = bytes;
  }
  return files;
}
async function inflateProjectEntry(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('ZIP compressé non lisible dans ce navigateur. Joins les fichiers texte.');
  }
  const stream = new Blob([bytes]).stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function readProjectZip(file) {
  if (file.size > 8 * 1024 * 1024) throw new Error('ZIP trop volumineux : 8 Mo maximum.');
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP illisible.');
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (count > 120 || centralOffset + centralSize > bytes.length) {
    throw new Error('ZIP refusé : trop de fichiers ou structure invalide.');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files = [];
  let offset = centralOffset;
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('ZIP illisible.');
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const nameBytes = bytes.slice(offset + 46, offset + 46 + nameLength);
    let name;
    try { name = decoder.decode(nameBytes); } catch { throw new Error('ZIP illisible.'); }
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error('ZIP protégé par mot de passe refusé.');
    const cleanPath = validateProjectPathClient(name);
    if (!cleanPath) throw new Error('Chemin ou type de fichier refusé dans le ZIP : ' + name.slice(0, 80));
    if (size > 2 * 1024 * 1024) throw new Error('Fichier trop volumineux dans le ZIP : ' + cleanPath);
    total += size;
    if (total > 8 * 1024 * 1024) throw new Error('ZIP refusé : contenu trop volumineux.');
    if (compressedSize > 0 && size / compressedSize > 100) {
      throw new Error('ZIP refusé : compression anormale.');
    }
    if (localOffset + 30 > bytes.length ||
        view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error('ZIP illisible.');
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw new Error('ZIP illisible.');
    let data;
    if (method === 0) data = bytes.slice(dataStart, dataEnd);
    else if (method === 8) data = await inflateProjectEntry(bytes.slice(dataStart, dataEnd));
    else throw new Error('ZIP refusé : compression non prise en charge.');
    if (data.length !== size) throw new Error('ZIP illisible.');
    let content;
    try { content = decoder.decode(data); } catch {
      throw new Error('Fichier texte illisible dans le ZIP : ' + cleanPath);
    }
    if (content.includes('\0')) throw new Error('Fichier binaire refusé : ' + cleanPath);
    files.push({ path: cleanPath, content, size });
  }
  return validateAttachedProjectFiles(files);
}
async function readAttachedProjectFiles(fileList) {
  const selected = [...fileList];
  if (!selected.length) return [];
  let files = [];
  for (const file of selected) {
    if (/\.zip$/i.test(file.name)) {
      files.push(...await readProjectZip(file));
    } else {
      const cleanPath = validateProjectPathClient(file.name);
      if (!cleanPath) throw new Error('Type de fichier refusé : ' + file.name);
      if (file.size > 512 * 1024) throw new Error('Fichier trop volumineux : ' + file.name);
      const content = await file.text();
      if (content.includes('\0')) throw new Error('Fichier binaire refusé : ' + file.name);
      files.push({ path: cleanPath, content, size: file.size });
    }
  }
  // Un ZIP de projet contient souvent un dossier racine unique : on le retire
  // pour garder des chemins simples, seulement si tous les fichiers le partagent.
  if (files.length > 1 && files.every((file) => file.path.includes('/'))) {
    const root = files[0].path.split('/')[0];
    if (files.every((file) => file.path.split('/')[0] === root)) {
      files = files.map((file) => Object.assign({}, file, {
        path: file.path.slice(root.length + 1),
      })).filter((file) => validateProjectPathClient(file.path));
    }
  }
  return validateAttachedProjectFiles(files);
}
function renderProjectAttachment(side) {
  const files = side ? sideAttachedProjectFiles : attachedProjectFiles;
  const preview = side ? $('#side-attach-preview') : $('#attach-preview');
  if (!preview) return;
  if (!files.length) {
    if (!(side ? sideAttachedImage : attachedImage)) {
      preview.hidden = true;
      preview.innerHTML = '';
    }
    return;
  }
  preview.innerHTML = '<div class="project-attach-list">' +
    files.slice(0, 8).map((file) =>
      '<span class="project-attach-chip"><span>' + esc(file.path) + '</span>' +
      '<small>' + esc(fmtBytes(file.size)) + '</small></span>').join('') +
    (files.length > 8
      ? '<span class="project-attach-chip">+' + (files.length - 8) + ' fichiers</span>' : '') +
    '<button class="btn-ghost small" id="' + (side ? 'side-' : '') +
    'project-attach-remove">Retirer</button></div>';
  preview.hidden = false;
  const remove = document.getElementById((side ? 'side-' : '') + 'project-attach-remove');
  if (remove) remove.addEventListener('click', () => clearProjectAttachment(side));
}
function clearProjectAttachment(side) {
  if (side) {
    sideAttachedProjectFiles = [];
    const input = $('#side-project-file-input');
    if (input) input.value = '';
  } else {
    attachedProjectFiles = [];
    const input = $('#project-file-input');
    if (input) input.value = '';
  }
  renderProjectAttachment(side);
}
async function handleProjectFilesSelected(side, fileList) {
  try {
    const files = await readAttachedProjectFiles(fileList);
    if (side) sideAttachedProjectFiles = files;
    else attachedProjectFiles = files;
    renderProjectAttachment(side);
  } catch (error) {
    if (side) showSideError(error.message || 'Fichiers illisibles.');
    else showError(error.message || 'Fichiers illisibles.');
  }
}
function downloadProject(message) {
  const stored = message && message.projectId
    ? projectDownloads.get(message.projectId) : null;
  if (!stored || !stored.zipBase64) {
    showError('Ce ZIP n’est plus en mémoire. Clique Régénérer pour le recréer.');
    return;
  }
  const binary = atob(stored.zipBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/zip' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = stored.fileName || 'cartel-ai-projet.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function requestProject(provider, model, prompt, files, signal) {
  const info = providerInfo(provider);
  const key = getKey(provider);
  let res;
  try {
    res = await projectRequest(info, key, {
      model,
      prompt,
      files: files.map((file) => ({ path: file.path, content: file.content })),
    }, signal);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Connexion impossible pour ' + info.label +
      ' (réseau). Vérifie ta connexion puis réessaie.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(errorMessage(res.status, JSON.stringify(data || {}), provider));
  }
  if (!data || typeof data.zipBase64 !== 'string' || !data.zipBase64 ||
      !Array.isArray(data.files) || !data.files.length) {
    throw new Error('Aucun projet reçu. Réessaie.');
  }
  return data;
}
function applyProjectResult(assistant, data, prompt, files) {
  const projectId = uid();
  assistant.projectId = projectId;
  assistant.projectPrompt = prompt;
  assistant.projectName = data.projectName || 'cartel-ai-projet';
  assistant.projectFileName = data.fileName || (assistant.projectName + '.zip');
  assistant.projectZipSize = data.zipSize || 0;
  assistant.projectFiles = data.files.map((file) => ({
    path: String(file.path || ''),
    size: Number(file.size) || 0,
    preview: String(file.preview || '').slice(0, 500),
  }));
  assistant.projectChanges = data.changes || {};
  assistant.projectWarnings = Array.isArray(data.warnings) ? data.warnings : [];
  assistant.content = typeof data.summary === 'string' && data.summary
    ? data.summary : 'Projet prêt.';
  projectDownloads.set(projectId, {
    zipBase64: data.zipBase64,
    fileName: assistant.projectFileName,
  });
  projectRequests.set(projectId, { prompt, files: files.slice() });
}
async function generateProjectMain(prompt, files, existingAssistant) {
  const conv = activeConv();
  if (!conv || streaming) return;
  const prov = providerOf(conv);
  const info = providerInfo(prov);
  if (!GUEST_MODE && !getKey(prov)) {
    showError(info.label + ' : ajoute ta clé dans Réglages.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  const meta = modelMeta(conv.model, prov);
  if (!conv.model || meta.files === false || meta.imageGeneration === true) {
    showError('Ce modèle ne crée pas de fichiers. Choisis un modèle avec le badge Fichiers.');
    modalProvider = prov; modelTarget = 'main'; modelFilter = 'files';
    document.querySelectorAll('[data-filter]').forEach((chip) =>
      chip.classList.toggle('active', chip.dataset.filter === 'files'));
    openModal('#model-modal'); renderModelList();
    return;
  }
  hideError();
  streaming = true;
  abortCtrl = new AbortController();
  $('#btn-send').hidden = true; $('#btn-stop').hidden = false;
  const assistant = existingAssistant || {
    role: 'assistant', content: '', reasoning: '', provider: prov, model: conv.model,
  };
  assistant.provider = prov;
  assistant.model = conv.model;
  assistant.projectGenerating = true;
  if (!existingAssistant) conv.messages.push(assistant);
  renderMessages();
  try {
    const data = await requestProject(prov, conv.model, prompt, files || [], abortCtrl.signal);
    applyProjectResult(assistant, data, prompt, files || []);
    conv.updatedAt = Date.now();
  } catch (e) {
    conv.messages = conv.messages.filter((m) => m !== assistant || existingAssistant);
    assistant.projectGenerating = false;
    saveConversations(); renderMessages();
    if (e.name !== 'AbortError') {
      showError(e.message || 'Création du projet impossible. Réessaie.',
        () => generateProjectMain(prompt, files, existingAssistant));
    }
    finishStreaming();
    return;
  }
  assistant.projectGenerating = false;
  saveConversations(); renderMessages(); renderWelcome();
  if (GUEST_MODE) guestHeartbeat();
  finishStreaming();
}
function regenerateMainProject(idx) {
  const conv = activeConv();
  if (!conv || streaming) return;
  const assistant = conv.messages[idx];
  if (!assistant) return;
  const stored = assistant.projectId ? projectRequests.get(assistant.projectId) : null;
  let prompt = stored ? stored.prompt : (assistant.projectPrompt || '');
  if (!prompt) {
    for (let i = idx - 1; i >= 0; i--) {
      if (conv.messages[i].role === 'user') { prompt = conv.messages[i].content || ''; break; }
    }
  }
  if (!prompt) { showError('Demande du projet introuvable.'); return; }
  if (assistant.provider && assistant.model) {
    conv.provider = assistant.provider;
    conv.model = assistant.model;
    activeProvider = assistant.provider;
    renderModelButton();
  }
  generateProjectMain(prompt, stored ? stored.files : [], assistant);
}
async function generateProjectSide(prompt, files, existingAssistant) {
  const conv = activeConv();
  if (!conv || sideStreaming) return;
  const side = ensureSide(conv);
  const prov = side.provider;
  const info = providerInfo(prov);
  if (!GUEST_MODE && !getKey(prov)) {
    showSideError(info.label + ' : ajoute ta clé dans Réglages.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  const meta = modelMeta(side.model, prov);
  if (!side.model || meta.files === false || meta.imageGeneration === true) {
    showSideError('Ce modèle ne crée pas de fichiers. Choisis un modèle avec le badge Fichiers.');
    modalProvider = prov; modelTarget = 'side'; modelFilter = 'files';
    document.querySelectorAll('[data-filter]').forEach((chip) =>
      chip.classList.toggle('active', chip.dataset.filter === 'files'));
    openModal('#model-modal'); renderModelList();
    return;
  }
  $('#side-error').hidden = true;
  sideStreaming = true;
  sideAbortCtrl = new AbortController();
  $('#side-send').hidden = true; $('#side-stop').hidden = false;
  const assistant = existingAssistant || {
    role: 'assistant', content: '', reasoning: '', provider: prov, model: side.model,
  };
  assistant.provider = prov;
  assistant.model = side.model;
  assistant.projectGenerating = true;
  if (!existingAssistant) side.messages.push(assistant);
  renderSide();
  try {
    const data = await requestProject(prov, side.model, prompt, files || [], sideAbortCtrl.signal);
    applyProjectResult(assistant, data, prompt, files || []);
  } catch (e) {
    side.messages = side.messages.filter((m) => m !== assistant || existingAssistant);
    assistant.projectGenerating = false;
    saveConversations(); renderSide();
    if (e.name !== 'AbortError') {
      showSideError(e.message || 'Création du projet impossible. Réessaie.',
        () => generateProjectSide(prompt, files, existingAssistant));
    }
    finishSideStreaming();
    return;
  }
  assistant.projectGenerating = false;
  saveConversations(); renderSide();
  if (GUEST_MODE) guestHeartbeat();
  finishSideStreaming();
}
function regenerateSideProject(idx) {
  const conv = activeConv();
  if (!conv || sideStreaming) return;
  const side = ensureSide(conv);
  const assistant = side.messages[idx];
  if (!assistant) return;
  const stored = assistant.projectId ? projectRequests.get(assistant.projectId) : null;
  let prompt = stored ? stored.prompt : (assistant.projectPrompt || '');
  if (!prompt) {
    for (let i = idx - 1; i >= 0; i--) {
      if (side.messages[i].role === 'user') { prompt = side.messages[i].content || ''; break; }
    }
  }
  if (!prompt) { showSideError('Demande du projet introuvable.'); return; }
  if (assistant.provider && assistant.model) {
    side.provider = assistant.provider;
    side.model = assistant.model;
    renderModelButton();
  }
  generateProjectSide(prompt, stored ? stored.files : [], assistant);
}

/* ---------------- Dictée vocale ---------------- */
function dictate(inputEl, btn) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showError('Dictée vocale indisponible.'); return; }
  const rec = new SR();
  rec.lang = 'fr-FR'; rec.interimResults = false;
  btn.classList.add('listening');
  rec.onresult = (e) => {
    const txt = e.results[0][0].transcript;
    inputEl.value = (inputEl.value ? inputEl.value + ' ' : '') + txt;
    autoGrow(inputEl); inputEl.focus();
  };
  rec.onend = () => btn.classList.remove('listening');
  rec.onerror = () => btn.classList.remove('listening');
  try { rec.start(); } catch { btn.classList.remove('listening'); }
}

/* ---------------- Modals / sidebar ---------------- */
function openModal(sel) { $(sel).hidden = false; }
function closeModal(sel) { $(sel).hidden = true; }
const LS_SIDEBAR_COLLAPSED = 'cartel_ai_sidebar_collapsed';
function isMobileSidebar() { return window.matchMedia('(max-width: 900px)').matches; }
function syncSidebarControls() {
  const sidebar = $('#sidebar');
  const expanded = isMobileSidebar()
    ? sidebar.classList.contains('open')
    : !document.body.classList.contains('sidebar-collapsed');
  for (const id of ['#btn-open-sidebar', '#btn-close-sidebar']) {
    const button = $(id);
    if (button) button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }
  const openButton = $('#btn-open-sidebar');
  if (openButton) {
    openButton.setAttribute('aria-label', expanded
      ? 'Masquer la barre latérale' : 'Afficher la barre latérale');
  }
}
function setSidebarCollapsed(collapsed, persist) {
  document.body.classList.toggle('sidebar-collapsed', Boolean(collapsed));
  if (persist !== false) {
    try { localStorage.setItem(LS_SIDEBAR_COLLAPSED, collapsed ? '1' : '0'); } catch { /* mémoire seulement */ }
  }
  syncSidebarControls();
}
function openSidebar() {
  if (isMobileSidebar()) {
    $('#sidebar').classList.add('open');
    $('#scrim').hidden = false;
    syncSidebarControls();
  } else {
    setSidebarCollapsed(false);
  }
}
function closeSidebar() {
  if (isMobileSidebar()) {
    $('#sidebar').classList.remove('open');
    if (!$('#side-panel').classList.contains('open')) $('#scrim').hidden = true;
    syncSidebarControls();
  } else {
    setSidebarCollapsed(true);
  }
}
function toggleSidebar() {
  if (isMobileSidebar()) {
    if ($('#sidebar').classList.contains('open')) closeSidebar();
    else openSidebar();
  } else {
    setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
  }
}
function closeSidebarMobile() {
  // Compatibilité des appels existants : ferme les tiroirs mobiles, sans
  // modifier la préférence desktop mémorisée.
  $('#sidebar').classList.remove('open');
  $('#side-panel').classList.remove('open');
  $('#scrim').hidden = true;
  syncSidebarControls();
}
function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 170) + 'px';
}

/* ---------------- Événements ---------------- */
function init() {
  if (!conversations.length) {
    const conv = { id: uid(), title: 'Nouvelle conversation', provider: activeProvider,
      model: defaultModelFor(activeProvider), system: '',
      temperature: 0.7, maxTokens: '', reasoningEffort: 'high', messages: [],
      side: { provider: activeProvider, model: defaultModelFor(activeProvider),
        effort: 'ultra', messages: [] },
      createdAt: Date.now(), updatedAt: Date.now() };
    conversations = [conv]; activeId = conv.id; saveConversations();
  }
  applyGuestUi();
  try {
    setSidebarCollapsed(localStorage.getItem(LS_SIDEBAR_COLLAPSED) === '1', false);
  } catch { syncSidebarControls(); }
  renderAll();

  $('#btn-new').addEventListener('click', () => { newConversation(); closeSidebarMobile(); });
  $('#conv-search').addEventListener('input', renderConvList);
  $('#btn-open-sidebar').addEventListener('click', toggleSidebar);
  $('#btn-close-sidebar').addEventListener('click', closeSidebar);
  $('#scrim').addEventListener('click', closeSidebarMobile);
  document.addEventListener('click', async (event) => {
    const button = event.target.closest && event.target.closest('.copy-code');
    if (!button) return;
    let source = '';
    try { source = decodeURIComponent(button.dataset.copySource || ''); }
    catch { source = button.closest('.code-block')?.querySelector('code')?.textContent || ''; }
    const old = button.innerHTML;
    try {
      await copyTextExact(source);
      button.textContent = 'Copié ✓';
    } catch {
      button.textContent = 'Copie impossible';
      showError('Copie impossible. Sélectionne le code manuellement.');
    }
    setTimeout(() => { button.innerHTML = old; }, 1400);
  });

  const openModelPicker = async (target) => {
    modelTarget = target;
    const conv = activeConv();
    modalProvider = target === 'side' && conv ? sideProviderOf(conv)
      : (conv ? providerOf(conv) : activeProvider);
    openModal('#model-modal'); renderModelList();
    if (GUEST_MODE && !guestModelsLive) {
      try { await fetchGuestModels(); renderModelButton(); } catch { /* erreur dans la modale */ }
      renderModelList();
    } else if (!GUEST_MODE && getKey(modalProvider) && !liveByProvider[modalProvider]) {
      try { await fetchModels(modalProvider); renderModelButton(); } catch { /* erreur dans la modale */ }
      renderModelList();
    }
  };
  $('#model-btn').addEventListener('click', () => openModelPicker('main'));
  $('#side-model-btn').addEventListener('click', () => openModelPicker('side'));
  document.querySelectorAll('[data-provider-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      if (tab.disabled) return;
      modalProvider = tab.dataset.providerTab;
      $('#family-filter').value = '';
      renderModelList();
      if (!GUEST_MODE && getKey(modalProvider) && !liveByProvider[modalProvider]) {
        try { await fetchModels(modalProvider); renderModelButton(); } catch { /* erreur dans la modale */ }
        renderModelList();
      }
    });
  });
  const switchProvider = async (target, prov) => {
    if (GUEST_MODE && !modelsFor(prov).length &&
        !(prov === 'pro' && guestProAuthorized())) {
      showError('Aucun modèle ' + providerInfo(prov).label + ' pour le moment.');
      renderAll();
      return;
    }
    if (GUEST_MODE && prov === 'pro' && guestProAuthorized() &&
        !modelsFor('pro').length) {
      showError(guestProUnavailableMessage());
    }
    const conv = ensureConv();
    if (target === 'side') {
      const side = ensureSide(conv);
      if (side.provider !== prov) {
        side.provider = prov;
        side.model = defaultModelFor(prov);
      }
    } else {
      const oldProv = providerOf(conv);
      if (oldProv !== prov) {
        if (conv.messages.some((x) => x.role !== 'notice')) {
          conv.messages.push({ role: 'notice', content: 'Changement d’accès  ' +
            providerInfo(oldProv).label + '  →  ' + providerInfo(prov).label });
        }
        conv.provider = prov;
        conv.model = defaultModelFor(prov);
        activeProvider = prov; localStorage.setItem(LS_PROVIDER, prov);
      }
    }
    conv.updatedAt = Date.now();
    saveConversations(); renderAll();
    if (!GUEST_MODE && getKey(prov) && !liveByProvider[prov]) {
      try { await fetchModels(prov); } catch (e) { showError(e.message); }
      // Après chargement Cartel Pro, modèle par défaut = premier modèle réel si vide.
      if (target === 'side') {
        const side = ensureSide(conv);
        if (side.provider === prov && !side.model) side.model = defaultModelFor(prov);
      } else if (providerOf(conv) === prov && !conv.model) {
        conv.model = defaultModelFor(prov);
      }
      saveConversations(); renderAll();
    }
  };
  $('#provider-select').addEventListener('change', (e) => switchProvider('main', e.target.value));
  $('#side-provider-select').addEventListener('change', (e) => switchProvider('side', e.target.value));
  $('#model-search').addEventListener('input', renderModelList);
  $('#family-filter').addEventListener('change', renderModelList);
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active'); modelFilter = chip.dataset.filter; renderModelList();
    });
  });
  $('#btn-refresh-models').addEventListener('click', async () => {
    if (GUEST_MODE) {
      try { await fetchGuestModels(); renderModelList(); renderModelButton(); }
      catch (e) { renderModelList(); showError(e.message); }
      return;
    }
    if (!getKey(modalProvider)) {
      showError(providerInfo(modalProvider).label + ' : ajoute ta clé dans Réglages.');
      return;
    }
    try { await fetchModels(modalProvider); renderModelList(); renderModelButton(); }
    catch (e) { renderModelList(); showError(e.message); }
  });

  $('#btn-settings').addEventListener('click', () => { if (GUEST_MODE) return; openModal('#settings-modal'); renderKeyStatus(); });
  for (const prov of Object.keys(PROVIDERS)) {
    const prefix = prov === 'pro' ? '#pro-' : (prov === 'max' ? '#max-' : '#');
    $(prefix + 'btn-save-key').addEventListener('click', async () => {
      const { input, status } = keyEls(prov);
      const v = input.value.trim();
      if (!v) { status.textContent = 'Colle ta clé d’abord.'; return; }
      localStorage.setItem(providerInfo(prov).lsKey, v);
      status.textContent = 'Enregistrée ✓';
      try {
        const n = await testKey(v, prov);
        status.textContent = 'Valide ✓ — ' + n + ' modèles';
        await fetchModels(prov).catch(() => {});
        renderWelcome(); renderModelButton(); renderConvList();
      } catch (e) { status.textContent = e.message; }
      input.value = '';
      input.placeholder = '••••••••••••';
    });
    $(prefix + 'btn-test-key').addEventListener('click', async () => {
      const { input, status } = keyEls(prov);
      const v = input.value.trim() || getKey(prov);
      if (!v) { status.textContent = 'Colle ta clé d’abord.'; return; }
      status.textContent = 'Test en cours…';
      try {
        const n = await testKey(v, prov);
        status.textContent = 'Valide ✓ — ' + n + ' modèles';
      } catch (e) { status.textContent = e.message; }
    });
    $(prefix + 'btn-delete-key').addEventListener('click', () => {
      const { status } = keyEls(prov);
      localStorage.removeItem(providerInfo(prov).lsKey);
      liveByProvider[prov] = false; errorByProvider[prov] = '';
      modelsByProvider[prov] = [];
      renderKeyStatus(); renderWelcome(); renderModelButton();
      status.textContent = 'Supprimée.';
    });
  }

  $('#btn-conv-settings').addEventListener('click', () => {
    const conv = ensureConv();
    $('#sys-prompt').value = conv.system || '';
    $('#temp').value = conv.temperature;
    $('#temp-out').textContent = String(conv.temperature).replace('.', ',');
    $('#max-tokens').value = conv.maxTokens || '';
    $('#reasoning-effort').value = conv.reasoningEffort || '';
    openModal('#conv-modal');
  });
  $('#temp').addEventListener('input', (e) => { $('#temp-out').textContent = e.target.value.replace('.', ','); });
  $('#btn-save-conv').addEventListener('click', () => {
    const conv = ensureConv();
    conv.system = $('#sys-prompt').value;
    conv.temperature = Number($('#temp').value);
    conv.maxTokens = $('#max-tokens').value;
    conv.reasoningEffort = $('#reasoning-effort').value;
    saveConversations(); renderModelButton(); closeModal('#conv-modal');
  });

  $('#btn-export').addEventListener('click', () => exportConversation());
  $('#btn-send').addEventListener('click', sendMessage);
  $('#btn-image-mode').addEventListener('click', () => {
    imageModeMain = !imageModeMain;
    if (imageModeMain) projectModeMain = false;
    renderImageMode();
    $('#input').focus();
  });
  $('#side-btn-image-mode').addEventListener('click', () => {
    imageModeSide = !imageModeSide;
    if (imageModeSide) projectModeSide = false;
    renderImageMode();
    $('#side-input').focus();
  });
  $('#btn-project-mode').addEventListener('click', () => {
    projectModeMain = !projectModeMain;
    if (projectModeMain) imageModeMain = false;
    renderImageMode();
    $('#input').focus();
  });
  $('#side-btn-project-mode').addEventListener('click', () => {
    projectModeSide = !projectModeSide;
    if (projectModeSide) imageModeSide = false;
    renderImageMode();
    $('#side-input').focus();
  });
  $('#btn-stop').addEventListener('click', () => { if (abortCtrl) abortCtrl.abort(); });
  const input = $('#input');
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });

  $('#btn-attach').addEventListener('click', () => {
    if (projectModeMain) $('#project-file-input').click();
    else $('#file-input').click();
  });
  $('#project-file-input').addEventListener('change', (e) => {
    handleProjectFilesSelected(false, e.target.files);
  });
  $('#file-input').addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 8 * 1024 * 1024) { showError('Image trop lourde (8 Mo maximum).'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      attachedImage = reader.result;
      const p = $('#attach-preview');
      p.innerHTML = '<img src="' + attachedImage + '" alt="Aperçu de l’image jointe">' +
        '<span class="muted">' + esc(file.name) + '</span>' +
        '<button class="btn-ghost small" id="attach-remove">Retirer</button>';
      p.hidden = false;
      $('#attach-remove').addEventListener('click', clearAttachment);
    };
    reader.readAsDataURL(file);
  });

  document.querySelectorAll('.modal').forEach((modal) => {
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });
    modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { modal.hidden = true; }));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
      closeSidebarMobile();
    }
  });

  $('#access-badge').addEventListener('click', () => { if (GUEST_MODE) return; openModal('#settings-modal'); renderKeyStatus(); });
  $('#effort-select').addEventListener('change', (e) => {
    const conv = ensureConv(); conv.reasoningEffort = e.target.value; saveConversations();
  });
  $('#side-effort').addEventListener('change', (e) => {
    const conv = ensureConv(); ensureSide(conv).effort = e.target.value; saveConversations();
  });
  $('#btn-mic').addEventListener('click', (e) => dictate($('#input'), e.currentTarget));
  $('#side-mic').addEventListener('click', (e) => dictate($('#side-input'), e.currentTarget));
  $('#side-send').addEventListener('click', sendSideMessage);
  $('#side-attach').addEventListener('click', () => {
    if (projectModeSide) $('#side-project-file-input').click();
    else $('#side-file-input').click();
  });
  $('#side-project-file-input').addEventListener('change', (e) => {
    handleProjectFilesSelected(true, e.target.files);
  });
  $('#side-file-input').addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 8 * 1024 * 1024) { showSideError('Image trop lourde (8 Mo maximum).'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      sideAttachedImage = reader.result;
      const p = $('#side-attach-preview');
      p.innerHTML = '<img src="' + sideAttachedImage + '" alt="Aperçu de l’image jointe">' +
        '<span class="muted">' + esc(file.name) + '</span>' +
        '<button class="btn-ghost small" id="side-attach-remove">Retirer</button>';
      p.hidden = false;
      $('#side-attach-remove').addEventListener('click', () => {
        sideAttachedImage = null; p.hidden = true; p.innerHTML = '';
        $('#side-file-input').value = '';
      });
    };
    reader.readAsDataURL(file);
  });
  $('#side-stop').addEventListener('click', () => { if (sideAbortCtrl) sideAbortCtrl.abort(); });
  const sideInput = $('#side-input');
  sideInput.addEventListener('input', () => autoGrow(sideInput));
  sideInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendSideMessage(); }
  });
  const sidePanel = $('#side-panel');
  $('#btn-toggle-side').addEventListener('click', () => {
    // Tiroir fermé par défaut : ne dégrade jamais le rendu principal.
    sidePanel.classList.toggle('open');
    $('#scrim').hidden = !sidePanel.classList.contains('open');
  });
  $('#btn-close-side').addEventListener('click', () => {
    sidePanel.classList.remove('open'); $('#scrim').hidden = true;
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    document.body.classList.add('resizing');
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { document.body.classList.remove('resizing'); renderModelButton(); syncSidebarControls(); }, 160);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault(); newConversation(); closeSidebarMobile();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault(); toggleSidebar();
    }
  });

  if (GUEST_MODE) {
    const loginForm = $('#guest-login-form');
    if (loginForm) loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorEl = $('#guest-login-error');
      if (errorEl) errorEl.textContent = '';
      try {
        const data = await guestJson('/api/guest/login', {
          method: 'POST',
          body: JSON.stringify({ code: $('#guest-code').value }),
        });
        $('#guest-code').value = '';
        await afterGuestLogin(data);
      } catch (error) {
        if (errorEl) errorEl.textContent = error.message;
      }
    });
    const logoutBtn = $('#btn-guest-logout');
    if (logoutBtn) logoutBtn.addEventListener('click', async () => {
      try { await guestJson('/api/guest/logout', { method: 'POST', body: '{}' }); } catch { /* session locale fermée */ }
      stopGuestEvents();
      stopGuestHeartbeat();
      guestProfile = null;
      hideGuestPseudo();
      renderGuestQuota(null);
      guestModelsLive = false;
      showGuestLogin('');
      closeSidebarMobile();
    });
    const pseudoForm = $('#guest-pseudo-form');
    if (pseudoForm) pseudoForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorEl = $('#guest-pseudo-error');
      const suggestionsEl = $('#guest-pseudo-suggestions');
      if (errorEl) errorEl.textContent = '';
      if (suggestionsEl) suggestionsEl.innerHTML = '';
      try {
        const data = await guestJson('/api/guest/pseudo', {
          method: 'POST',
          body: JSON.stringify({ pseudo: $('#guest-pseudo-input').value }),
        });
        applyGuestPayload(data);
        hideGuestPseudo();
        await fetchGuestModels().catch(() => {});
        renderAll();
      } catch (error) {
        if (errorEl) errorEl.textContent = error.message;
        const suggestions = error.data && Array.isArray(error.data.suggestions)
          ? error.data.suggestions : [];
        if (suggestionsEl && suggestions.length) {
          suggestionsEl.innerHTML = '<span>Idées libres :</span>' + suggestions.map((item) =>
            '<button type="button" class="chip" data-pseudo-suggestion="' + esc(item) + '">' +
            esc(item) + '</button>').join('');
          suggestionsEl.querySelectorAll('[data-pseudo-suggestion]').forEach((button) => {
            button.addEventListener('click', () => {
              $('#guest-pseudo-input').value = button.dataset.pseudoSuggestion;
              $('#guest-pseudo-input').focus();
            });
          });
        }
      }
    });
    const pseudoCancel = $('#guest-pseudo-cancel');
    if (pseudoCancel) pseudoCancel.addEventListener('click', hideGuestPseudo);
    const pseudoBtn = $('#btn-guest-pseudo');
    if (pseudoBtn) pseudoBtn.addEventListener('click', () => showGuestPseudo(true));
    checkGuestSession();
  } else {
    for (const prov of Object.keys(PROVIDERS)) {
      if (getKey(prov)) fetchModels(prov)
        .then(() => { renderModelButton(); renderConvList(); })
        .catch(() => { renderModelButton(); });
    }
  }
}
document.addEventListener('DOMContentLoaded', init);
