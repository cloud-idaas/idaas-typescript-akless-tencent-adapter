# Changelog

## 0.1.1-beta.0 (Unreleased)

- Use Core SDK and PAM Client 0.1.1-beta.0.

## 0.1.0-beta.5

- Accept Tencent STS responses that provide only `expiredTime` (Unix seconds). When several expiration fields are present, use the earliest.
- Use PAM Client 0.1.0-beta.5 with Core SDK 0.1.0-beta.4 for STS credentials.

## 0.1.0-beta.4

- Support optional STS session duration in seconds. Omit it to keep the PAM default.

## 0.1.0-beta.3

- Include this adapter repository name and build version in PAM STS User-Agent headers.
- Use Core SDK and PAM SDK 0.1.0-beta.3.

## 0.1.0-beta.2

- Publish a maintenance prerelease with no API changes.

## 0.1.0-beta.1

- Support renewable credentials for the Tencent Cloud SDK and COS.
- Accept supported Tencent Cloud credential expiration formats and report retrieval failures consistently.
- Provide CommonJS/ESM packages, TypeScript declarations, and English/Chinese usage documentation.
