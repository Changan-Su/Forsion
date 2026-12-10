#!/usr/bin/env bash
set -euo pipefail
app=$1
[[ "$FORSION_MAC_TEAM" =~ ^[A-Z0-9]{10}$ ]] || { echo "::error::Invalid expected Developer ID team"; exit 1; }
codesign --verify --deep --strict "$app"
# The outer app must have the expected Developer ID. Nested third-party
# frameworks retain their own designated requirements during deep verification.
codesign --verify -R="anchor apple generic and certificate leaf[subject.OU] = \"$FORSION_MAC_TEAM\" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" "$app"
spctl --assess --type execute --verbose=4 "$app"
xcrun stapler validate "$app"
