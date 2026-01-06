#!/bin/bash
# Environment setup for Firecrawl Desktop
# This script is sourced by pixi activation

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIRECRAWL_DIR="$(dirname "$SCRIPT_DIR")"

# Create data directory if it doesn't exist
mkdir -p "$FIRECRAWL_DIR/.firecrawl"

# Set PostgreSQL environment
export PGDATA="$FIRECRAWL_DIR/.firecrawl/pgdata"
export PGHOST="localhost"
export PGPORT="5432"
export PGUSER="$USER"
export PGDATABASE="firecrawl"

# Set connection URLs for Firecrawl
export NUQ_DATABASE_URL="postgres://$USER@localhost:5432/firecrawl"
export NUQ_RABBITMQ_URL="amqp://localhost:5672"
export REDIS_URL="redis://localhost:6379"

# Set default API port
export PORT="${PORT:-3002}"
