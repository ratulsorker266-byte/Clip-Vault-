# ClipVault Security Specification (Phase 0)

## Data Invariants
1. User profiles at `/users/{userId}` can only be read, created, or updated by the verified Google-authenticated owner (`request.auth.uid == userId && request.auth.token.email_verified == true`).
2. Users cannot list `/users` (prevents email/PII enumeration).
3. Saved download metadata at `/users/{userId}/downloads/{downloadId}` requires an existing parent `/users/{userId}` document and strict `uid == request.auth.uid` ownership.
4. `createdAt` and `updatedAt` must match `request.time` on creation, and `createdAt` / `uid` / `id` are immutable after creation.
5. All string fields enforce `.size()` bounds and IDs enforce `^[a-zA-Z0-9_\\-]+$`.

## Dirty Dozen Adversarial Payloads (All Must Return PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/{userId}`.
2. Authenticated read of another user's `/users/{otherUserId}` profile (PII leak check).
3. Unverified email token (`email_verified == false`) attempting to create `/users/{userId}`.
4. List query on `/users` collection.
5. Creating `/users/{userId}` with forged `uid != request.auth.uid`.
6. Creating `/users/{userId}` with shadow field `isAdmin: true` or `role: "admin"`.
7. Creating `/users/{userId}` with client-forged `createdAt` timestamp instead of `serverTimestamp()`.
8. Updating `/users/{userId}` to mutate immutable `createdAt` or `uid`.
9. Creating `/users/{userId}/downloads/{id}` with 2KB oversized ID or 5KB title.
10. Creating `/users/{userId}/downloads/{id}` when parent `/users/{userId}` document does not exist.
11. Updating `/users/{userId}/downloads/{id}` to overwrite `sourceUrl` or `fileSize` (only `title` is mutable).
12. Listing `/users/{otherUserId}/downloads` as another signed-in user.
