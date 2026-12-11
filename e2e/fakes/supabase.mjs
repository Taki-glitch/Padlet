// Faux client Supabase pour les tests locaux (e2e/a11y.spec.mjs) : aucune requête réseau.
// Rôle lu dans localStorage « fake-role » (admin | user) ; absent = déconnecté.
const role = localStorage.getItem("fake-role");
const user = role ? { id: "u-test", email: `${role}@auth.padlet.invalid` } : null;
const session = user ? { access_token: "x.e30.x", user } : null;
const ok = (data) => Promise.resolve({ data, error: null });
const query = (result) => { const chain = new Proxy({}, { get: (_, key) => key === "then" ? (resolve) => resolve({ data: result, error: null }) : () => chain }); return chain; };
export function createClient() {
  return {
    auth: {
      getSession: () => ok({ session }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithPassword: () => Promise.resolve({ data: null, error: new Error("hors ligne") }),
      signOut: () => ok(null),
      updateUser: () => ok(null),
      mfa: { getAuthenticatorAssuranceLevel: () => ok({ currentLevel: "aal1", nextLevel: "aal1" }), listFactors: () => ok({ all: [], totp: [] }), enroll: () => ok(null), challenge: () => ok(null), verify: () => ok(null), unenroll: () => ok(null) }
    },
    from: (table) => query(table === "profiles" ? { username: role, role } : []),
    rpc: () => ok(12 * 1024 * 1024),
    functions: { invoke: (name) => ok(name === "firebase-custom-token" ? { token: "t", uid: "u-test", role } : { users: [] }) },
    storage: { from: () => ({ list: () => ok([]), createSignedUrl: () => ok({ signedUrl: "data:text/plain,test" }), download: () => ok(new Blob()), upload: () => ok(null), remove: () => ok(null) }) }
  };
}
