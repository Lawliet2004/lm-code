# Sign-in and provisioning

## Methods

| Method | Use |
| --- | --- |
| OpenID Connect | The normal way: Entra ID, Okta, Google Workspace, Keycloak, any other provider with discovery |
| SAML | Through a broker, such as Keycloak, that offers OpenID Connect |
| One-time code | The first owner, invitations and recovery. Turn it off with "Require single sign-on" |

LM Code stores no passwords. A second factor is a matter of the identity
provider. With "Accept only sign-ins with a second factor", the provider must
report the method in the `amr` claim.

## Connect an identity provider

1. Register a confidential web application with your provider. The redirect
   address is `https://<server>/v1/auth/oidc/callback`. Scopes: `openid`,
   `email`, `profile`.
2. Open **Integrations → Single sign-on → Add connection**. Enter the issuer,
   client ID and secret. The server reads the rest from the issuer.
3. Sign in with it in a private window.
4. Only then turn on **Settings → Require single sign-on**.

| Provider | Issuer |
| --- | --- |
| Entra ID | `https://login.microsoftonline.com/<tenant ID>/v2.0` |
| Okta | `https://<name>.okta.com` |
| Google Workspace | `https://accounts.google.com`. Set the allowed domain: the server then checks the Workspace claim, not only the address |
| Keycloak | `https://<host>/realms/<realm>` |

**Create accounts at the first sign-in** gives new people the chosen role, for
the allowed domains only. Otherwise they need an invitation or SCIM.

If the provider breaks and nobody can sign in, run this on the server:

```bash
lmcode-enterprise-server recover <organization> <owner's email>
```

## Desktop app

The app opens the system browser and waits on a loopback address. It uses PKCE
and never sees a password. The session is stored in the app's vault, whose key
is in the credential store of the operating system.

## Sessions

| | Console | Desktop |
| --- | --- | --- |
| Holds | A cookie: HttpOnly, Secure, SameSite=Strict | An access token for one hour and a refresh token |
| Ends | After 8 hours (1 to 72) | After 30 days |

A refresh token works once. If it is used again, the session ends and a
critical incident opens. Deactivating a person or revoking a device ends the
sessions at once. A device notices it at its next contact and then stops all
models, agents and tools.

## SCIM 2.0

1. Create a token in **Integrations** with the use *User provisioning*.
2. Enter `https://<server>/scim/v2` and the token at your provider.

Users and groups can be created, changed and removed. A group becomes a team.
Removing or deactivating a user ends the access at once. Deleting the data is a
separate request. Filters: `userName eq`, `externalId eq`, `displayName eq`.
Bulk operations, sorting and password changes are not supported, and
`/ServiceProviderConfig` says so.

## Libraries

OpenID Connect uses the `openidconnect` crate. Hashes, signatures and
encryption come from `ring`, `sha2`, `hmac` and `aes-gcm`. LM Code implements
no cryptography of its own.
