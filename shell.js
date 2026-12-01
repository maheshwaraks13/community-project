// ============================================================================
// Rainwater Harvesting Planner — Application Shell (Auth, Onboarding, Data, Legal)
// ============================================================================
(function () {
  'use strict';

  const cfg = window.APP_CONFIG || {};
  const SUPABASE_URL = (cfg.SUPABASE_URL || '').trim();
  const SUPABASE_ANON_KEY = (cfg.SUPABASE_ANON_KEY || '').trim();
  const PLAUSIBLE_DOMAIN = (cfg.PLAUSIBLE_DOMAIN || '').trim();
  const CONTACT_EMAIL = (cfg.CONTACT_EMAIL || 'privacy@example.com').trim();

  const esc = window.esc || function (str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (s) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s];
    });
  };

  // ==========================================================================
  // STATE
  // ==========================================================================
  let sb = null;
  let currentSession = null;
  let currentProfile = null;
  let recoveryMode = false;
  let pendingVerifyEmail = '';
  let authSubView = 'login'; // login | signup | forgot | check-email | reset
  let onboardingStep = 1;
  let onboardingDraft = {
    city: 'Delhi',
    lat: 28.614,
    lon: 77.209,
    roofArea: 100,
    roofType: 'RCC',
    persons: 4,
    soilType: 'Loamy',
    gwDepth: 12
  };
  let errorReportCount = 0;
  const MAX_ERROR_REPORTS = 5;

  // ==========================================================================
  // ANALYTICS (Plausible — loaded only when PLAUSIBLE_DOMAIN is set)
  // ==========================================================================
  function initAnalytics() {
    if (!PLAUSIBLE_DOMAIN) return;
    if (document.querySelector('script[data-plausible-rwh]')) return;
    const s = document.createElement('script');
    s.defer = true;
    s.setAttribute('data-domain', PLAUSIBLE_DOMAIN);
    s.setAttribute('data-plausible-rwh', '1');
    s.src = 'https://plausible.io/js/script.js';
    document.head.appendChild(s);
  }

  function trackEvent(eventName) {
    if (!PLAUSIBLE_DOMAIN) return;
    try {
      if (typeof window.plausible === 'function') {
        window.plausible(eventName);
      }
    } catch (_) {}
  }

  // ==========================================================================
  // ERROR TRACKING (capped at 5 reports per page load)
  // ==========================================================================
  async function reportClientError(message, stack) {
    if (!sb || errorReportCount >= MAX_ERROR_REPORTS) return;
    errorReportCount++;
    try {
      await sb.from('error_logs').insert({
        user_id: currentSession?.user?.id || null,
        message: String(message || 'Unknown error').slice(0, 500),
        stack: stack ? String(stack).slice(0, 2000) : null,
        url: location.href.slice(0, 500)
      });
    } catch (_) {
      // Never throw from error telemetry
    }
  }

  window.addEventListener('error', function (ev) {
    reportClientError(ev.message || 'Uncaught error', ev.error?.stack || `${ev.filename}:${ev.lineno}:${ev.colno}`);
  });

  window.addEventListener('unhandledrejection', function (ev) {
    const reason = ev.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection');
    const stack = reason instanceof Error ? reason.stack : null;
    reportClientError(msg, stack);
  });

  // ==========================================================================
  // PLAIN-ENGLISH ERROR MAPPING (never show raw backend errors)
  // ==========================================================================
  function mapError(err) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'You appear to be offline. Check your internet connection and try again.';
    }
    const raw = (err && (err.message || err.error_description || err.error || String(err))) || '';
    const msg = raw.toLowerCase();

    if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('load failed')) {
      return 'Unable to connect to the server. Check your internet connection and try again.';
    }
    if (msg.includes('invalid login credentials') || msg.includes('invalid_credentials')) {
      return 'Incorrect email or password.';
    }
    if (msg.includes('email not confirmed')) {
      return 'Your email is not verified yet. Please check your inbox or click Resend.';
    }
    if (msg.includes('already registered') || msg.includes('already exists') || msg.includes('user_already_exists')) {
      return 'An account with this email already exists. Try signing in instead.';
    }
    if (msg.includes('rate limit') || msg.includes('too many') || err?.status === 429) {
      if (msg.includes('30 saved assessments')) {
        return 'You have reached the limit of 30 saved assessments per hour. Please try again later.';
      }
      return 'Too many attempts. Please wait a minute and try again.';
    }
    if (msg.includes('weak password') || msg.includes('password should be') || msg.includes('at least')) {
      return 'Password must be at least 8 characters and include both a letter and a number.';
    }
    if (msg.includes('expired') || msg.includes('invalid token') || msg.includes('otp')) {
      return 'This link has expired or is invalid. Please request a new one.';
    }
    return 'Something went wrong while processing your request. Please try again.';
  }

  // ==========================================================================
  // VALIDATION HELPERS
  // ==========================================================================
  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
  }

  function isValidPassword(pw) {
    const s = String(pw || '');
    return s.length >= 8 && /[A-Za-z]/.test(s) && /[0-9]/.test(s);
  }

  function setButtonBusy(btn, busy, busyLabel, idleLabel) {
    if (!btn) return;
    btn.disabled = !!busy;
    btn.textContent = busy ? busyLabel : idleLabel;
  }

  // ==========================================================================
  // VIEW VISIBILITY & ROUTING
  // ==========================================================================
  const KNOWN_HASHES = new Set([
    '', '#/', '#/app', '#/login', '#/signup', '#/forgot', '#/reset-password',
    '#/privacy', '#/terms', '#/account'
  ]);

  function hideAllSections() {
    document.getElementById('appBootLoading').style.display = 'none';
    document.getElementById('authView').style.display = 'none';
    document.getElementById('onboardingView').style.display = 'none';
    document.getElementById('legalView').style.display = 'none';
    document.getElementById('plannerShell').style.display = 'none';
    window._plannerUnlocked = false;
  }

  function updateHeaderAuth() {
    const emailEl = document.getElementById('headerUserEmail');
    const accBtn = document.getElementById('accountNavBtn');
    const outBtn = document.getElementById('logoutBtn');
    const signedIn = !!(currentSession && currentSession.user && currentSession.user.email_confirmed_at);

    if (signedIn) {
      emailEl.textContent = currentSession.user.email || '';
      emailEl.style.display = 'inline-block';
      accBtn.style.display = 'inline-flex';
      outBtn.style.display = 'inline-flex';
    } else {
      emailEl.style.display = 'none';
      accBtn.style.display = 'none';
      outBtn.style.display = 'none';
    }
  }

  function route() {
    updateHeaderAuth();
    const hash = location.hash || '';

    // Check unknown hash -> in-app 404
    if (!KNOWN_HASHES.has(hash)) {
      hideAllSections();
      render404();
      return;
    }

    // Legal routes accessible regardless of auth state
    if (hash === '#/privacy') {
      hideAllSections();
      renderPrivacyPage();
      return;
    }
    if (hash === '#/terms') {
      hideAllSections();
      renderTermsPage();
      return;
    }

    // Password recovery screen
    if (recoveryMode || hash === '#/reset-password') {
      authSubView = 'reset';
      hideAllSections();
      renderAuthView();
      return;
    }

    const isVerifiedUser = !!(currentSession && currentSession.user && currentSession.user.email_confirmed_at);

    if (!isVerifiedUser) {
      if (hash === '#/signup') authSubView = 'signup';
      else if (hash === '#/forgot') authSubView = 'forgot';
      else if (authSubView !== 'check-email') authSubView = 'login';
      hideAllSections();
      renderAuthView();
      return;
    }

    // Signed in & verified
    if (!currentProfile || !currentProfile.onboarded) {
      hideAllSections();
      renderOnboarding();
      return;
    }

    if (hash === '#/account') {
      hideAllSections();
      renderAccountPage();
      return;
    }

    // Show planner
    hideAllSections();
    document.getElementById('plannerShell').style.display = 'block';
    window._plannerUnlocked = true;
    if (!window._lastResult) {
      applyProfileToPlanner(currentProfile);
      window.calculate(false);
    }
    loadSavedAssessments();
  }

  // ==========================================================================
  // AUTH VIEWS
  // ==========================================================================
  function renderAuthView(bannerHtml) {
    const el = document.getElementById('authView');
    el.style.display = 'block';

    if (!sb) {
      el.innerHTML = `<div class="auth-card"><div class="panel-header">⚙️ Setup Required</div><div class="panel-body">
        <div class="alert alert-warn">Configure <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code> in <code>config.js</code> to enable authentication and saved assessments.</div>
      </div></div>`;
      return;
    }

    const banner = bannerHtml || '';

    if (authSubView === 'signup') {
      el.innerHTML = `<div class="auth-card">
        <div class="panel-header">📝 Create Account</div>
        <div class="panel-body">
          ${banner}
          <form id="signupForm" novalidate>
            <div class="form-group">
              <label for="suEmail">Email</label>
              <input type="email" id="suEmail" autocomplete="email" required placeholder="you@example.com">
              <div id="suEmailErr" class="field-error" role="alert"></div>
            </div>
            <div class="form-group">
              <label for="suPass">Password (8+ chars, letter &amp; number)</label>
              <input type="password" id="suPass" autocomplete="new-password" required>
              <div id="suPassErr" class="field-error" role="alert"></div>
            </div>
            <div class="form-group">
              <label for="suConfirm">Confirm Password</label>
              <input type="password" id="suConfirm" autocomplete="new-password" required>
              <div id="suConfirmErr" class="field-error" role="alert"></div>
            </div>
            <div class="checkbox-row">
              <input type="checkbox" id="suTerms">
              <label for="suTerms" style="margin:0;font-weight:500">I agree to the <a href="#/terms">Terms of Use</a> and <a href="#/privacy">Privacy Policy</a>.</label>
            </div>
            <div id="suTermsErr" class="field-error" role="alert"></div>
            <div id="suGlobalErr" class="field-error" role="alert"></div>
            <button type="submit" id="suBtn" class="calc-btn">Create Account</button>
          </form>
          <div class="auth-links">
            <span>Already have an account? <button type="button" class="link-btn" onclick="location.hash='#/login'">Sign in</button></span>
          </div>
        </div>
      </div>`;
      document.getElementById('signupForm').addEventListener('submit', handleSignup);
      return;
    }

    if (authSubView === 'check-email') {
      el.innerHTML = `<div class="auth-card">
        <div class="panel-header">📧 Check Your Email</div>
        <div class="panel-body">
          <div class="alert alert-ok">We sent a confirmation link to <b>${esc(pendingVerifyEmail || 'your email')}</b>. Click the link in your inbox to activate your account, then sign in.</div>
          <div id="resendStatus" style="margin:10px 0;font-size:0.84rem" role="status"></div>
          <button type="button" id="resendBtn" class="shell-btn shell-btn-primary" style="width:100%">Resend Verification Email</button>
          <div class="auth-links">
            <button type="button" class="link-btn" onclick="location.hash='#/login'">Back to Sign in</button>
          </div>
        </div>
      </div>`;
      document.getElementById('resendBtn').addEventListener('click', handleResendVerification);
      return;
    }

    if (authSubView === 'forgot') {
      el.innerHTML = `<div class="auth-card">
        <div class="panel-header">🔑 Reset Password</div>
        <div class="panel-body">
          <p style="font-size:0.86rem;color:var(--text2);margin-bottom:14px">Enter your email address and we will send a password reset link.</p>
          <form id="forgotForm" novalidate>
            <div class="form-group">
              <label for="fpEmail">Email</label>
              <input type="email" id="fpEmail" autocomplete="email" required placeholder="you@example.com">
              <div id="fpEmailErr" class="field-error" role="alert"></div>
            </div>
            <div id="fpStatus" style="margin:8px 0;font-size:0.84rem" role="status"></div>
            <button type="submit" id="fpBtn" class="calc-btn">Send Reset Link</button>
          </form>
          <div class="auth-links">
            <button type="button" class="link-btn" onclick="location.hash='#/login'">Back to Sign in</button>
          </div>
        </div>
      </div>`;
      document.getElementById('forgotForm').addEventListener('submit', handleForgotPassword);
      return;
    }

    if (authSubView === 'reset') {
      el.innerHTML = `<div class="auth-card">
        <div class="panel-header">🔒 Choose a New Password</div>
        <div class="panel-body">
          <form id="resetForm" novalidate>
            <div class="form-group">
              <label for="rpPass">New Password (8+ chars, letter &amp; number)</label>
              <input type="password" id="rpPass" autocomplete="new-password" required>
              <div id="rpPassErr" class="field-error" role="alert"></div>
            </div>
            <div class="form-group">
              <label for="rpConfirm">Confirm New Password</label>
              <input type="password" id="rpConfirm" autocomplete="new-password" required>
              <div id="rpConfirmErr" class="field-error" role="alert"></div>
            </div>
            <div id="rpStatus" class="field-error" role="alert"></div>
            <button type="submit" id="rpBtn" class="calc-btn">Update Password</button>
          </form>
        </div>
      </div>`;
      document.getElementById('resetForm').addEventListener('submit', handleResetPassword);
      return;
    }

    // Default: Login
    el.innerHTML = `<div class="auth-card">
      <div class="panel-header">🔐 Sign In to Planner</div>
      <div class="panel-body">
        ${banner}
        <form id="loginForm" novalidate>
          <div class="form-group">
            <label for="liEmail">Email</label>
            <input type="email" id="liEmail" autocomplete="email" required placeholder="you@example.com">
            <div id="liEmailErr" class="field-error" role="alert"></div>
          </div>
          <div class="form-group">
            <label for="liPass">Password</label>
            <input type="password" id="liPass" autocomplete="current-password" required>
            <div id="liPassErr" class="field-error" role="alert"></div>
          </div>
          <div id="liGlobalErr" class="field-error" role="alert"></div>
          <div id="liResendWrap" style="display:none;margin:8px 0">
            <button type="button" id="liResendBtn" class="btn-sm">Resend Verification Email</button>
          </div>
          <button type="submit" id="liBtn" class="calc-btn">Sign In</button>
        </form>
        <div class="auth-links">
          <button type="button" class="link-btn" onclick="location.hash='#/forgot'">Forgot password?</button>
          <button type="button" class="link-btn" onclick="location.hash='#/signup'">Create account</button>
        </div>
      </div>
    </div>`;
    document.getElementById('loginForm').addEventListener('submit', handleLogin);
    const resendBtn = document.getElementById('liResendBtn');
    if (resendBtn) resendBtn.addEventListener('click', handleResendVerification);
  }

  async function handleLogin(e) {
    e.preventDefault();
    const email = document.getElementById('liEmail').value.trim();
    const password = document.getElementById('liPass').value;
    document.getElementById('liEmailErr').textContent = '';
    document.getElementById('liPassErr').textContent = '';
    document.getElementById('liGlobalErr').textContent = '';
    document.getElementById('liResendWrap').style.display = 'none';

    let valid = true;
    if (!isValidEmail(email)) {
      document.getElementById('liEmailErr').textContent = 'Please enter a valid email address.';
      valid = false;
    }
    if (!password) {
      document.getElementById('liPassErr').textContent = 'Please enter your password.';
      valid = false;
    }
    if (!valid) return;

    const btn = document.getElementById('liBtn');
    setButtonBusy(btn, true, 'Signing in...', 'Sign In');
    try {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) {
        if (String(error.message || '').toLowerCase().includes('email not confirmed')) {
          pendingVerifyEmail = email;
          document.getElementById('liResendWrap').style.display = 'block';
        }
        document.getElementById('liGlobalErr').textContent = mapError(error);
        return;
      }
      if (!data?.user?.email_confirmed_at) {
        pendingVerifyEmail = email;
        await sb.auth.signOut();
        document.getElementById('liGlobalErr').textContent = 'Please verify your email before signing in.';
        document.getElementById('liResendWrap').style.display = 'block';
        return;
      }
      currentSession = data.session;
      trackEvent('Login');
      await loadUserProfile();
      location.hash = '#/app';
      route();
    } catch (err) {
      document.getElementById('liGlobalErr').textContent = mapError(err);
    } finally {
      setButtonBusy(btn, false, 'Signing in...', 'Sign In');
    }
  }

  async function handleSignup(e) {
    e.preventDefault();
    const email = document.getElementById('suEmail').value.trim();
    const password = document.getElementById('suPass').value;
    const confirm = document.getElementById('suConfirm').value;
    const terms = document.getElementById('suTerms').checked;

    document.getElementById('suEmailErr').textContent = '';
    document.getElementById('suPassErr').textContent = '';
    document.getElementById('suConfirmErr').textContent = '';
    document.getElementById('suTermsErr').textContent = '';
    document.getElementById('suGlobalErr').textContent = '';

    let valid = true;
    if (!isValidEmail(email)) {
      document.getElementById('suEmailErr').textContent = 'Please enter a valid email address.';
      valid = false;
    }
    if (!isValidPassword(password)) {
      document.getElementById('suPassErr').textContent = 'Password must be at least 8 characters and include a letter and a number.';
      valid = false;
    }
    if (password !== confirm) {
      document.getElementById('suConfirmErr').textContent = 'Passwords do not match.';
      valid = false;
    }
    if (!terms) {
      document.getElementById('suTermsErr').textContent = 'You must accept the Terms of Use and Privacy Policy.';
      valid = false;
    }
    if (!valid) return;

    const btn = document.getElementById('suBtn');
    setButtonBusy(btn, true, 'Creating account...', 'Create Account');
    try {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: location.origin + location.pathname }
      });
      if (error) {
        document.getElementById('suGlobalErr').textContent = mapError(error);
        return;
      }
      if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        document.getElementById('suGlobalErr').textContent = 'An account with this email already exists. Try signing in instead.';
        return;
      }
      pendingVerifyEmail = email;
      trackEvent('Signup');
      authSubView = 'check-email';
      renderAuthView();
    } catch (err) {
      document.getElementById('suGlobalErr').textContent = mapError(err);
    } finally {
      setButtonBusy(btn, false, 'Creating account...', 'Create Account');
    }
  }

  async function handleResendVerification() {
    if (!pendingVerifyEmail) return;
    const btn = document.getElementById('resendBtn') || document.getElementById('liResendBtn');
    const statusEl = document.getElementById('resendStatus') || document.getElementById('liGlobalErr');
    setButtonBusy(btn, true, 'Sending...', 'Resend Verification Email');
    try {
      const { error } = await sb.auth.resend({
        type: 'signup',
        email: pendingVerifyEmail,
        options: { emailRedirectTo: location.origin + location.pathname }
      });
      if (error) {
        if (statusEl) statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(error))}</div>`;
      } else {
        if (statusEl) statusEl.innerHTML = `<div class="alert alert-ok">Verification email resent to ${esc(pendingVerifyEmail)}.</div>`;
      }
    } catch (err) {
      if (statusEl) statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(err))}</div>`;
    } finally {
      setButtonBusy(btn, false, 'Sending...', 'Resend Verification Email');
    }
  }

  async function handleForgotPassword(e) {
    e.preventDefault();
    const email = document.getElementById('fpEmail').value.trim();
    const errEl = document.getElementById('fpEmailErr');
    const statusEl = document.getElementById('fpStatus');
    errEl.textContent = '';
    statusEl.innerHTML = '';

    if (!isValidEmail(email)) {
      errEl.textContent = 'Please enter a valid email address.';
      return;
    }

    const btn = document.getElementById('fpBtn');
    setButtonBusy(btn, true, 'Sending...', 'Send Reset Link');
    try {
      await sb.auth.resetPasswordForEmail(email, {
        redirectTo: location.origin + location.pathname + '#/reset-password'
      });
      // Always show generic message without revealing whether account exists
      statusEl.innerHTML = `<div class="alert alert-ok">If an account exists for that email, a password reset link has been sent.</div>`;
    } catch (err) {
      if (navigator.onLine === false) {
        statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(err))}</div>`;
      } else {
        statusEl.innerHTML = `<div class="alert alert-ok">If an account exists for that email, a password reset link has been sent.</div>`;
      }
    } finally {
      setButtonBusy(btn, false, 'Sending...', 'Send Reset Link');
    }
  }

  async function handleResetPassword(e) {
    e.preventDefault();
    const pw = document.getElementById('rpPass').value;
    const confirm = document.getElementById('rpConfirm').value;
    document.getElementById('rpPassErr').textContent = '';
    document.getElementById('rpConfirmErr').textContent = '';
    document.getElementById('rpStatus').textContent = '';

    let valid = true;
    if (!isValidPassword(pw)) {
      document.getElementById('rpPassErr').textContent = 'Password must be at least 8 characters and include a letter and a number.';
      valid = false;
    }
    if (pw !== confirm) {
      document.getElementById('rpConfirmErr').textContent = 'Passwords do not match.';
      valid = false;
    }
    if (!valid) return;

    const btn = document.getElementById('rpBtn');
    setButtonBusy(btn, true, 'Updating...', 'Update Password');
    try {
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) {
        document.getElementById('rpStatus').textContent = mapError(error);
        return;
      }
      recoveryMode = false;
      await sb.auth.signOut();
      currentSession = null;
      currentProfile = null;
      authSubView = 'login';
      location.hash = '#/login';
      renderAuthView(`<div class="alert alert-ok">Password updated. Please sign in with your new password.</div>`);
    } catch (err) {
      document.getElementById('rpStatus').textContent = mapError(err);
    } finally {
      setButtonBusy(btn, false, 'Updating...', 'Update Password');
    }
  }

  document.getElementById('logoutBtn').addEventListener('click', async function () {
    const btn = this;
    setButtonBusy(btn, true, 'Logging out...', 'Log out');
    try {
      await sb.auth.signOut();
      trackEvent('Logout');
    } catch (_) {}
    currentSession = null;
    currentProfile = null;
    window._lastResult = null;
    setButtonBusy(btn, false, 'Logging out...', 'Log out');
    location.hash = '#/login';
    route();
  });

  // ==========================================================================
  // PROFILE & 3-STEP ONBOARDING
  // ==========================================================================
  async function loadUserProfile() {
    if (!sb || !currentSession?.user?.id) {
      currentProfile = null;
      return;
    }
    const { data, error } = await sb
      .from('profiles')
      .select('*')
      .eq('id', currentSession.user.id)
      .maybeSingle();
    if (error) {
      currentProfile = { id: currentSession.user.id, onboarded: false };
      return;
    }
    currentProfile = data || { id: currentSession.user.id, onboarded: false };
  }

  function applyProfileToPlanner(profile) {
    if (!profile) return;
    if (profile.city && document.getElementById('city')) {
      document.getElementById('city').value = profile.city;
    }
    if (profile.lat != null) document.getElementById('latInput').value = profile.lat;
    if (profile.lon != null) document.getElementById('lonInput').value = profile.lon;
    if (profile.roof_area != null) document.getElementById('roofArea').value = profile.roof_area;
    if (profile.roof_type) document.getElementById('roofType').value = profile.roof_type;
    if (profile.persons != null) document.getElementById('persons').value = profile.persons;
    if (profile.soil_type) document.getElementById('soilType').value = profile.soil_type;
    if (profile.gw_depth != null) document.getElementById('gwDepth').value = profile.gw_depth;
  }

  function renderOnboarding() {
    const el = document.getElementById('onboardingView');
    el.style.display = 'block';

    const cityOptions = Object.keys(window.CITY_COORDS || { Delhi: 1 }).map(c =>
      `<option value="${esc(c)}" ${onboardingDraft.city === c ? 'selected' : ''}>${esc(c)}</option>`
    ).join('');

    let stepBody = '';
    if (onboardingStep === 1) {
      stepBody = `
        <h3 style="margin-bottom:8px">Step 1 of 3 — Select Your City</h3>
        <p style="font-size:0.84rem;color:var(--text2);margin-bottom:14px">Choose your nearest Indian city to pre-fill coordinates for live rainfall and forecast data.</p>
        <div class="form-group">
          <label for="obCity">City</label>
          <select id="obCity">${cityOptions}</select>
        </div>
        <div id="obErr" class="field-error" role="alert"></div>
        <div class="wizard-nav">
          <span></span>
          <button type="button" id="obNext1" class="shell-btn shell-btn-primary">Next →</button>
        </div>`;
    } else if (onboardingStep === 2) {
      stepBody = `
        <h3 style="margin-bottom:8px">Step 2 of 3 — Roof &amp; Household</h3>
        <div class="form-group">
          <label for="obRoofArea">Roof Area (m², 10–5000)</label>
          <input type="number" id="obRoofArea" min="10" max="5000" value="${esc(onboardingDraft.roofArea)}">
          <div id="obRoofErr" class="field-error" role="alert"></div>
        </div>
        <div class="form-group">
          <label for="obRoofType">Roof Type</label>
          <select id="obRoofType">
            <option value="RCC" ${onboardingDraft.roofType==='RCC'?'selected':''}>RCC Flat (0.90)</option>
            <option value="Mangalore" ${onboardingDraft.roofType==='Mangalore'?'selected':''}>Mangalore Tile (0.80)</option>
            <option value="Metal" ${onboardingDraft.roofType==='Metal'?'selected':''}>Metal Sheet (0.85)</option>
            <option value="Thatch" ${onboardingDraft.roofType==='Thatch'?'selected':''}>Thatch (0.60)</option>
          </select>
        </div>
        <div class="form-group">
          <label for="obPersons">Household Size (persons, 1–500)</label>
          <input type="number" id="obPersons" min="1" max="500" value="${esc(onboardingDraft.persons)}">
          <div id="obPersonsErr" class="field-error" role="alert"></div>
        </div>
        <div class="wizard-nav">
          <button type="button" id="obBack2" class="shell-btn">← Back</button>
          <button type="button" id="obNext2" class="shell-btn shell-btn-primary">Next →</button>
        </div>`;
    } else {
      stepBody = `
        <h3 style="margin-bottom:8px">Step 3 of 3 — Soil &amp; Groundwater</h3>
        <div class="form-group">
          <label for="obSoil">Soil Type</label>
          <select id="obSoil">
            <option value="Sandy" ${onboardingDraft.soilType==='Sandy'?'selected':''}>Sandy</option>
            <option value="Loamy" ${onboardingDraft.soilType==='Loamy'?'selected':''}>Loamy</option>
            <option value="Clay" ${onboardingDraft.soilType==='Clay'?'selected':''}>Clay</option>
            <option value="Rock" ${onboardingDraft.soilType==='Rock'?'selected':''}>Rock / Hardpan</option>
          </select>
        </div>
        <div class="form-group">
          <label for="obGw">Groundwater Depth (m, 1–80)</label>
          <input type="number" id="obGw" min="1" max="80" step="0.5" value="${esc(onboardingDraft.gwDepth)}">
          <div id="obGwErr" class="field-error" role="alert"></div>
        </div>
        <div id="obSaveErr" class="field-error" role="alert"></div>
        <div class="wizard-nav">
          <button type="button" id="obBack3" class="shell-btn">← Back</button>
          <button type="button" id="obFinish" class="shell-btn shell-btn-primary">Finish Setup ✓</button>
        </div>`;
    }

    el.innerHTML = `<div class="wizard-card">
      <div class="panel-header">🌱 Welcome — Quick Site Setup</div>
      <div class="wizard-steps">
        <div class="wizard-step-pill ${onboardingStep===1?'active':onboardingStep>1?'done':''}">1. City</div>
        <div class="wizard-step-pill ${onboardingStep===2?'active':onboardingStep>2?'done':''}">2. Roof</div>
        <div class="wizard-step-pill ${onboardingStep===3?'active':''}">3. Soil</div>
      </div>
      <div class="panel-body">${stepBody}</div>
    </div>`;

    if (onboardingStep === 1) {
      document.getElementById('obNext1').addEventListener('click', () => {
        const c = document.getElementById('obCity').value;
        onboardingDraft.city = c;
        const coords = (window.CITY_COORDS && window.CITY_COORDS[c]) || { lat: 28.614, lon: 77.209 };
        onboardingDraft.lat = coords.lat;
        onboardingDraft.lon = coords.lon;
        onboardingStep = 2;
        renderOnboarding();
      });
    } else if (onboardingStep === 2) {
      document.getElementById('obBack2').addEventListener('click', () => { onboardingStep = 1; renderOnboarding(); });
      document.getElementById('obNext2').addEventListener('click', () => {
        const ra = parseFloat(document.getElementById('obRoofArea').value);
        const rt = document.getElementById('obRoofType').value;
        const ps = parseInt(document.getElementById('obPersons').value, 10);
        document.getElementById('obRoofErr').textContent = '';
        document.getElementById('obPersonsErr').textContent = '';
        let ok = true;
        if (!Number.isFinite(ra) || ra < 10 || ra > 5000) {
          document.getElementById('obRoofErr').textContent = 'Roof area must be between 10 and 5000 m².';
          ok = false;
        }
        if (!Number.isFinite(ps) || ps < 1 || ps > 500) {
          document.getElementById('obPersonsErr').textContent = 'Household size must be between 1 and 500.';
          ok = false;
        }
        if (!ok) return;
        onboardingDraft.roofArea = ra;
        onboardingDraft.roofType = rt;
        onboardingDraft.persons = ps;
        onboardingStep = 3;
        renderOnboarding();
      });
    } else {
      document.getElementById('obBack3').addEventListener('click', () => { onboardingStep = 2; renderOnboarding(); });
      document.getElementById('obFinish').addEventListener('click', saveOnboarding);
    }
  }

  async function saveOnboarding() {
    const soil = document.getElementById('obSoil').value;
    const gw = parseFloat(document.getElementById('obGw').value);
    document.getElementById('obGwErr').textContent = '';
    document.getElementById('obSaveErr').textContent = '';

    if (!Number.isFinite(gw) || gw < 1 || gw > 80) {
      document.getElementById('obGwErr').textContent = 'Groundwater depth must be between 1 and 80 m.';
      return;
    }

    onboardingDraft.soilType = soil;
    onboardingDraft.gwDepth = gw;

    const btn = document.getElementById('obFinish');
    setButtonBusy(btn, true, 'Saving...', 'Finish Setup ✓');
    try {
      const payload = {
        id: currentSession.user.id,
        city: onboardingDraft.city,
        lat: onboardingDraft.lat,
        lon: onboardingDraft.lon,
        roof_area: onboardingDraft.roofArea,
        roof_type: onboardingDraft.roofType,
        persons: onboardingDraft.persons,
        soil_type: onboardingDraft.soilType,
        gw_depth: onboardingDraft.gwDepth,
        onboarded: true,
        updated_at: new Date().toISOString()
      };
      const { data, error } = await sb.from('profiles').upsert(payload).select().single();
      if (error) {
        document.getElementById('obSaveErr').textContent = mapError(error);
        return;
      }
      currentProfile = data || payload;
      trackEvent('Onboarded');
      applyProfileToPlanner(currentProfile);
      location.hash = '#/app';
      route();
    } catch (err) {
      document.getElementById('obSaveErr').textContent = mapError(err);
    } finally {
      setButtonBusy(btn, false, 'Saving...', 'Finish Setup ✓');
    }
  }

  // ==========================================================================
  // SAVED ASSESSMENTS (CRUD + Empty State + Rate-Limit Handling)
  // ==========================================================================
  async function loadSavedAssessments() {
    const body = document.getElementById('savedAssessmentsBody');
    if (!sb || !currentSession?.user?.id || !body) return;

    body.innerHTML = `<div class="spinner-wrap" role="status"><div class="spinner"></div><div>Loading saved assessments...</div></div>`;

    try {
      const { data, error } = await sb
        .from('assessments')
        .select('id, title, inputs, summary, created_at')
        .eq('user_id', currentSession.user.id)
        .order('created_at', { ascending: false });

      if (error) {
        body.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(error))}</div>`;
        return;
      }

      if (!data || data.length === 0) {
        body.innerHTML = `<div class="empty-state">
          <div style="font-weight:700;font-size:0.95rem;margin-bottom:6px">Nothing saved yet</div>
          <p style="font-size:0.84rem;margin-bottom:12px">Run a calculation in the planner, enter a name, and click <b>Save Assessment</b> to keep a record here.</p>
          <button type="button" class="shell-btn shell-btn-primary" onclick="document.getElementById('saveTitleInput').focus()">Name &amp; Save Current Site</button>
        </div>`;
        return;
      }

      const cards = data.map(row => {
        const inp = row.inputs || {};
        const sum = row.summary || {};
        const dateStr = new Date(row.created_at).toLocaleDateString();
        const scoreStr = sum.totalScore != null ? `${Number(sum.totalScore).toFixed(0)}/100` : '—';
        const tankStr = sum.tankSize != null ? `${Number(sum.tankSize).toFixed(1)} m³` : '—';
        return `<div class="saved-item">
          <div>
            <div class="saved-item-title">${esc(row.title)}</div>
            <div class="saved-item-meta">
              ${esc(inp.city || 'Custom')} · ${esc(inp.roofArea || '—')} m² ${esc(inp.roofType || '')}<br>
              Score: <b>${esc(scoreStr)}</b> · Tank: <b>${esc(tankStr)}</b> · ${esc(dateStr)}
            </div>
          </div>
          <div class="saved-item-actions">
            <button type="button" class="btn-sm" data-reopen-id="${esc(row.id)}">Reopen</button>
            <button type="button" class="btn-sm" data-delete-id="${esc(row.id)}" style="color:var(--red)">Delete</button>
          </div>
        </div>`;
      }).join('');

      body.innerHTML = `<div class="saved-list">${cards}</div>`;

      body.querySelectorAll('[data-reopen-id]').forEach(btn => {
        btn.addEventListener('click', () => {
          const item = data.find(r => r.id === btn.getAttribute('data-reopen-id'));
          if (!item || !item.inputs) return;
          const inp = item.inputs;
          if (inp.city) document.getElementById('city').value = inp.city;
          if (inp.lat != null) document.getElementById('latInput').value = inp.lat;
          if (inp.lon != null) document.getElementById('lonInput').value = inp.lon;
          if (inp.roofArea != null) document.getElementById('roofArea').value = inp.roofArea;
          if (inp.roofType) document.getElementById('roofType').value = inp.roofType;
          if (inp.soilType) document.getElementById('soilType').value = inp.soilType;
          if (inp.gwDepth != null) document.getElementById('gwDepth').value = inp.gwDepth;
          if (inp.persons != null) document.getElementById('persons').value = inp.persons;
          if (inp.perPerson != null) document.getElementById('perPersonUse').value = inp.perPerson;
          if (inp.tankOverride != null) document.getElementById('tankOverride').value = inp.tankOverride;
          if (inp.waterValue != null) document.getElementById('waterValue').value = inp.waterValue;
          document.getElementById('saveTitleInput').value = item.title || '';
          window.scrollTo({ top: 0, behavior: 'smooth' });
          window.calculate(false);
        });
      });

      body.querySelectorAll('[data-delete-id]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-delete-id');
          setButtonBusy(btn, true, 'Deleting...', 'Delete');
          try {
            const { error: delErr } = await sb.from('assessments').delete().eq('id', id).eq('user_id', currentSession.user.id);
            if (delErr) {
              alert(mapError(delErr));
              setButtonBusy(btn, false, 'Deleting...', 'Delete');
              return;
            }
            loadSavedAssessments();
          } catch (err) {
            alert(mapError(err));
            setButtonBusy(btn, false, 'Deleting...', 'Delete');
          }
        });
      });
    } catch (err) {
      body.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(err))}</div>`;
    }
  }

  document.getElementById('refreshSavedBtn').addEventListener('click', loadSavedAssessments);

  document.getElementById('saveAssessmentBtn').addEventListener('click', async function () {
    const titleEl = document.getElementById('saveTitleInput');
    const titleErrEl = document.getElementById('saveTitleError');
    const statusEl = document.getElementById('saveAssessmentStatus');
    titleErrEl.textContent = '';
    statusEl.textContent = '';

    const title = titleEl.value.trim();
    if (!title || title.length > 120) {
      titleErrEl.textContent = 'Enter a name between 1 and 120 characters.';
      return;
    }
    if (!window._lastResult) {
      titleErrEl.textContent = 'Run Calculate first before saving.';
      return;
    }

    const btn = this;
    setButtonBusy(btn, true, 'Saving...', '💾 Save Assessment');
    try {
      const r = window._lastResult;
      const { error } = await sb.from('assessments').insert({
        user_id: currentSession.user.id,
        title,
        inputs: r.inputs,
        summary: {
          totalScore: r.totalScore,
          verdict: r.verdict,
          tankSize: r.tankSize,
          annualYieldL: r.annualYieldL,
          avgCoverage: r.avgCoverage,
          stressScore: r.stressScore,
          payback: r.payback
        }
      });
      if (error) {
        statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(error))}</div>`;
        return;
      }
      trackEvent('SaveAssessment');
      statusEl.innerHTML = `<div class="alert alert-ok">Saved "${esc(title)}".</div>`;
      titleEl.value = '';
      loadSavedAssessments();
    } catch (err) {
      statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(err))}</div>`;
    } finally {
      setButtonBusy(btn, false, 'Saving...', '💾 Save Assessment');
    }
  });

  // ==========================================================================
  // LIVE 7-DAY FORECAST VIA EDGE FUNCTION (weather-proxy)
  // ==========================================================================
  window.loadLiveForecastViaProxy = async function () {
    const btn = document.getElementById('loadLiveForecastBtn');
    const statusEl = document.getElementById('forecastApiStatus');
    if (!sb || !currentSession?.access_token) {
      if (statusEl) statusEl.innerHTML = `<div class="alert alert-danger" role="alert">Please sign in to load the live forecast.</div>`;
      return;
    }
    const lat = parseFloat(document.getElementById('latInput').value);
    const lon = parseFloat(document.getElementById('lonInput').value);

    setButtonBusy(btn, true, 'Loading forecast...', 'Load live 7-day forecast');
    if (statusEl) statusEl.textContent = 'Fetching 7-day forecast via secure proxy...';

    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/weather-proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${currentSession.access_token}`,
          'apikey': SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ lat, lon })
      });

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = res.status === 429
          ? 'Too many forecast requests. Please wait a minute and try again.'
          : res.status === 400
            ? (payload.error || 'Coordinates must be within India (lat 6.5–37.5°N, lon 68.0–97.5°E).')
            : mapError({ status: res.status, message: payload.error || '' });
        if (statusEl) statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(msg)}</div>`;
        return;
      }

      if (typeof window.initForecast === 'function') {
        window.initForecast(payload.daily_rain_mm || [], payload.dates || []);
      }
      trackEvent('LiveForecast');
      if (statusEl) statusEl.innerHTML = `<span style="color:var(--green)">✅ Loaded live 7-day rainfall forecast.</span>`;
    } catch (err) {
      if (statusEl) statusEl.innerHTML = `<div class="alert alert-danger" role="alert">${esc(mapError(err))}</div>`;
    } finally {
      setButtonBusy(btn, false, 'Loading forecast...', 'Load live 7-day forecast');
    }
  };

  // ==========================================================================
  // ACCOUNT PAGE & DELETE ACCOUNT EDGE FUNCTION
  // ==========================================================================
  function renderAccountPage() {
    const el = document.getElementById('legalView');
    el.style.display = 'block';
    el.innerHTML = `<div class="legal-card">
      <h2>Account Settings</h2>
      <p>Signed in as <b>${esc(currentSession?.user?.email || '')}</b></p>
      <div style="margin:14px 0">
        <button type="button" class="shell-btn shell-btn-primary" onclick="location.hash='#/app'">← Back to Planner</button>
      </div>
      <hr style="border:none;border-top:1px solid var(--border);margin:20px 0">
      <h3 style="color:var(--red)">Delete Account</h3>
      <p>Permanently delete your account, saved profile, and all saved assessments. This action cannot be undone.</p>
      <div class="form-group" style="max-width:320px;margin-top:10px">
        <label for="deleteConfirmInput">Type <b>DELETE</b> to confirm</label>
        <input type="text" id="deleteConfirmInput" placeholder="DELETE" autocomplete="off">
        <div id="deleteAccErr" class="field-error" role="alert"></div>
      </div>
      <button type="button" id="deleteAccBtn" class="shell-btn shell-btn-danger">Delete My Account</button>
    </div>`;

    document.getElementById('deleteAccBtn').addEventListener('click', async function () {
      const val = document.getElementById('deleteConfirmInput').value.trim();
      const errEl = document.getElementById('deleteAccErr');
      errEl.textContent = '';
      if (val !== 'DELETE') {
        errEl.textContent = 'Please type DELETE in all caps to confirm.';
        return;
      }
      const btn = this;
      setButtonBusy(btn, true, 'Deleting...', 'Delete My Account');
      try {
        const res = await fetch(`${SUPABASE_URL}/functions/v1/delete-account`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${currentSession.access_token}`,
            'apikey': SUPABASE_ANON_KEY
          }
        });
        if (!res.ok) {
          const p = await res.json().catch(() => ({}));
          errEl.textContent = mapError({ status: res.status, message: p.error || '' });
          setButtonBusy(btn, false, 'Deleting...', 'Delete My Account');
          return;
        }
        trackEvent('AccountDeleted');
        await sb.auth.signOut();
        currentSession = null;
        currentProfile = null;
        window._lastResult = null;
        authSubView = 'login';
        location.hash = '#/login';
        route();
      } catch (err) {
        errEl.textContent = mapError(err);
        setButtonBusy(btn, false, 'Deleting...', 'Delete My Account');
      }
    });
  }

  // ==========================================================================
  // LEGAL PAGES (#/privacy, #/terms) & IN-APP 404
  // ==========================================================================
  function renderPrivacyPage() {
    const el = document.getElementById('legalView');
    el.style.display = 'block';
    el.innerHTML = `<div class="legal-card">
      <h2>Privacy Policy (DPDP Act 2023 Aligned)</h2>
      <div class="alert alert-warn"><b>Template Notice:</b> This privacy notice is a template and must be reviewed and customized by legal counsel before production launch.</div>
      <h3>1. Data We Collect</h3>
      <ul>
        <li><b>Account Data:</b> Email address and authentication credentials managed via Supabase Auth.</li>
        <li><b>Site &amp; Assessment Data:</b> City, latitude/longitude, roof area, roof type, household size, soil type, groundwater depth, and saved feasibility assessments.</li>
        <li><b>Reliability Telemetry:</b> Client-side error messages, stack traces, and page URLs (capped at 5 per page load) to diagnose bugs.</li>
      </ul>
      <h3>2. Purpose of Processing</h3>
      <p>We process your personal data solely to authenticate your account, pre-fill your site parameters, store your rainwater harvesting assessments, and maintain service security and reliability.</p>
      <h3>3. Data Processors &amp; Third-Party Services</h3>
      <ul>
        <li><b>Supabase:</b> Authentication, PostgreSQL database storage, and Edge Functions.</li>
        <li><b>NASA POWER &amp; Open-Meteo:</b> Public meteorological services queried with site coordinates (no email or user ID is sent).</li>
        <li><b>Plausible Analytics (Optional):</b> Cookieless aggregate usage events, active only if configured by the site operator.</li>
      </ul>
      <h3>4. Your Rights under India's Digital Personal Data Protection (DPDP) Act, 2023</h3>
      <ul>
        <li><b>Right to Access &amp; Correction:</b> View and update your saved site profile and assessments at any time.</li>
        <li><b>Right to Erasure:</b> Permanently delete your account and all associated records via <a href="#/account">Account Settings</a>.</li>
        <li><b>Grievance Redressal:</b> Contact our Data Protection / Grievance Officer at <a href="mailto:${esc(CONTACT_EMAIL)}">${esc(CONTACT_EMAIL)}</a>.</li>
      </ul>
      <p style="margin-top:16px"><button type="button" class="shell-btn shell-btn-primary" onclick="location.hash='#/app'">← Back</button></p>
    </div>`;
  }

  function renderTermsPage() {
    const el = document.getElementById('legalView');
    el.style.display = 'block';
    el.innerHTML = `<div class="legal-card">
      <h2>Terms of Use</h2>
      <h3>1. Planning-Tool Disclaimer</h3>
      <p><b>Important:</b> This application is an educational and preliminary engineering planning tool. In particular, <b>the summer outlook is a rainfall-based stress outlook, not a weather forecast</b>. Always consult a qualified civil or hydrogeological engineer before constructing storage tanks or groundwater recharge structures.</p>
      <h3>2. Account Rules</h3>
      <ul>
        <li>You must provide a valid email address and confirm it before accessing the planner.</li>
        <li>You are responsible for keeping your password confidential and for all activity under your account.</li>
        <li>Automated abuse or exceeding fair-use rate limits (30 saved assessments/hour; 20 forecast requests/minute) is prohibited.</li>
      </ul>
      <h3>3. No Warranty</h3>
      <p>The service is provided "as is" and "as available" without warranties of any kind, express or implied, regarding accuracy, availability, or fitness for a particular purpose.</p>
      <h3>4. Changes &amp; Contact</h3>
      <p>We may update these terms from time to time; continued use after changes constitutes acceptance. Questions may be sent to <a href="mailto:${esc(CONTACT_EMAIL)}">${esc(CONTACT_EMAIL)}</a>.</p>
      <p style="margin-top:16px"><button type="button" class="shell-btn shell-btn-primary" onclick="location.hash='#/app'">← Back</button></p>
    </div>`;
  }

  function render404() {
    const el = document.getElementById('legalView');
    el.style.display = 'block';
    el.innerHTML = `<div class="legal-card" style="text-align:center;max-width:460px">
      <div style="font-size:3rem;font-weight:800;color:var(--accent)">404</div>
      <h2>Page Not Found</h2>
      <p>The route <code>${esc(location.hash)}</code> does not exist.</p>
      <p style="margin-top:16px"><button type="button" class="shell-btn shell-btn-primary" onclick="location.hash='#/app'">Go to Planner</button></p>
    </div>`;
  }

  // ==========================================================================
  // BOOTSTRAP
  // ==========================================================================
  async function init() {
    initAnalytics();

    const isConfigured = SUPABASE_URL && SUPABASE_ANON_KEY &&
      !SUPABASE_URL.includes('YOUR_PROJECT_ID') &&
      !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY') &&
      window.supabase && typeof window.supabase.createClient === 'function';

    if (!isConfigured) {
      sb = null;
      route();
      return;
    }

    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    sb.auth.onAuthStateChange(async (event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        recoveryMode = true;
        currentSession = session;
        route();
        return;
      }
      if (event === 'SIGNED_OUT') {
        currentSession = null;
        currentProfile = null;
        route();
        return;
      }
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        currentSession = session;
        if (session?.user?.email_confirmed_at && !recoveryMode) {
          await loadUserProfile();
          route();
        }
      }
    });

    try {
      const { data } = await sb.auth.getSession();
      currentSession = data?.session || null;
      if (location.hash === '#/reset-password' || location.hash.includes('type=recovery')) {
        recoveryMode = true;
      }
      if (currentSession?.user?.email_confirmed_at && !recoveryMode) {
        await loadUserProfile();
      }
    } catch (_) {
      currentSession = null;
    }

    window.addEventListener('hashchange', route);
    route();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
