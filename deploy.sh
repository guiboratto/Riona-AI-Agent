#!/bin/bash
# One-command deploy: commits, pushes, GitHub Actions deploys to Render
# Usage: ./deploy.sh "commit message"

set -e

MSG="${1:-chore: auto-deploy $(date '+%Y-%m-%d %H:%M')}"

echo "📦 Committing changes..."
git add -A
git commit -m "$MSG" || echo "Nothing to commit"

echo "🚀 Pushing to main (triggers GitHub Actions → Render deploy)..."
git push origin main

echo ""
echo "✅ Push complete! GitHub Actions will now:"
echo "   1. Run CI (lint, typecheck, tests)"
echo "   2. Build project"
echo "   3. Trigger Render deploy via API"
echo "   4. Wait for deploy to go live"
echo "   5. Verify /api/health endpoint"
echo ""
echo "📊 Watch progress: https://github.com/guiboratto/Riona-AI-Agent/actions"
echo "🔗 Render Dashboard: https://dashboard.render.com/web/srv-XXXXXX"