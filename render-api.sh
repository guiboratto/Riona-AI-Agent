#!/bin/bash
# Render API helpers for Termux — add your keys once at top or export as env vars
# Usage: ./render-api.sh deploy | logs | status | env

# === SET THESE ONCE (or export RENDER_API_KEY / RENDER_SERVICE_ID in shell) ===
RENDER_API_KEY="${RENDER_API_KEY:-rnd_RXozGceaObKcXxauoLGMUnRzieTo}"
RENDER_SERVICE_ID="${RENDER_SERVICE_ID:-srv-dcb1ogavcj2c73bnacig}"

API_BASE="https://api.render.com/v1/services/$RENDER_SERVICE_ID"

auth_header=(-H "Authorization: Bearer $RENDER_API_KEY" -H "Content-Type: application/json")

case "${1:-help}" in
  deploy)
    echo "🚀 Triggering deploy..."
    RESPONSE=$(curl -s -X POST "${auth_header[@]}" "$API_BASE/deploys")
    DEPLOY_ID=$(echo "$RESPONSE" | jq -r '.id // empty')
    if [ -z "$DEPLOY_ID" ] || [ "$DEPLOY_ID" = "null" ]; then
      echo "❌ Failed to trigger deploy"
      echo "$RESPONSE" | jq .
      exit 1
    fi
    echo "✅ Deploy triggered: $DEPLOY_ID"
    echo "📊 Polling status..."
    while true; do
      sleep 15
      STATUS_RESPONSE=$(curl -s "${auth_header[@]}" "$API_BASE/deploys/$DEPLOY_ID")
      STATUS=$(echo "$STATUS_RESPONSE" | jq -r '.status // empty')
      echo "   Status: $STATUS"
      case "$STATUS" in
        "live") echo "✅ Deploy live!"; break ;;
        "build_failed"|"update_failed"|"canceled"|"pre_deploy_failed")
          echo "❌ Deploy failed: $STATUS"; echo "$STATUS_RESPONSE" | jq .; exit 1 ;;
      esac
    done
    ;;

  logs)
    echo "📜 Fetching recent logs..."
    curl -s "${auth_header[@]}" "$API_BASE/logs?limit=100" | jq -r '.logs[] | "\(.timestamp) \(.message)"'
    ;;

  tail)
    echo "📜 Tailing logs (Ctrl+C to stop)..."
    while true; do
      curl -s "${auth_header[@]}" "$API_BASE/logs?limit=20" | jq -r '.logs[] | "\(.timestamp) \(.message)"'
      sleep 5
    done
    ;;

  status)
    echo "📊 Service status:"
    curl -s "${auth_header[@]}" "$API_BASE" | jq '{id, name, serviceDetails: {url, status}, createdAt, updatedAt}'
    ;;

  env)
    echo "🔧 Environment variables:"
    curl -s "${auth_header[@]}" "$API_BASE/env-vars" | jq '.envVars[] | "\(.key)=\(.value // "[secret]")"'
    ;;

  set-env)
    # Usage: ./render-api.sh set-env KEY VALUE
    KEY="$2"
    VALUE="$3"
    if [ -z "$KEY" ] || [ -z "$VALUE" ]; then
      echo "Usage: $0 set-env KEY VALUE"
      exit 1
    fi
    echo "Setting $KEY..."
    curl -s -X PUT "${auth_header[@]}" "$API_BASE/env-vars" \
      -d "{\"envVars\":[{\"key\":\"$KEY\",\"value\":\"$VALUE\"}]}" | jq .
    ;;

  help|*)
    echo "Render API Helper for Termux"
    echo ""
    echo "Setup: export RENDER_API_KEY=xxx RENDER_SERVICE_ID=srv-xxx"
    echo "       Or edit this file and replace YOUR_API_KEY_HERE / YOUR_SERVICE_ID_HERE"
    echo ""
    echo "Commands:"
    echo "  $0 deploy     — Trigger deploy and wait for live"
    echo "  $0 logs       — Show recent logs"
    echo "  $0 tail       — Tail logs (live)"
    echo "  $0 status     — Show service status"
    echo "  $0 env        — List env vars"
    echo "  $0 set-env K V — Set env var"
    ;;
esac