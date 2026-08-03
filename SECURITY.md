# Security policy

## Reporting a vulnerability

Do not open a public issue for credentials, exposed tokens, service-account files, or a suspected security vulnerability. Report it privately to the repository owner with a short description and reproduction details.

## Handling credentials

- Keep secrets in ignored local configuration files or in the hosting provider environment.
- Use the tracked `*.example` files only as templates; do not place real values in them.
- Rotate a credential immediately if it is committed, shared, or appears in build logs.
- Restrict Firebase service-account permissions to the minimum required for the application.
