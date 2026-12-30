#!/bin/bash
# Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.

source ./Docker/scripts/env_functions.sh

if [ "$DOCKER_ENV" != "true" ]; then
    export_env_vars
fi

if [[ "$DATABASE_PROVIDER" == "postgresql" || "$DATABASE_PROVIDER" == "mysql" || "$DATABASE_PROVIDER" == "psql_bouncer" ]]; then
    export DATABASE_URL
    # An image carries the client of one database. With another it would migrate and then fail at the first query.
    if [ -n "$DATABASE_CLIENT_OF_IMAGE" ]; then
        if [ "${DATABASE_PROVIDER/psql_bouncer/postgresql}" != "${DATABASE_CLIENT_OF_IMAGE/psql_bouncer/postgresql}" ]; then
            echo "Error: this image is built for $DATABASE_CLIENT_OF_IMAGE, and DATABASE_PROVIDER is $DATABASE_PROVIDER."
            echo "Build the image for your database: docker compose up -d --build, with docker-compose.yaml of the repository."
            exit 1
        fi
    fi
    echo "Deploying migrations for $DATABASE_PROVIDER"
    if [ "$DOCKER_ENV" = "true" ]; then
        # The image already has the client inside dist, and its files may be read-only: nothing is written here.
        if [ "$DATABASE_PROVIDER" = "psql_bouncer" ]; then
            migrations=./prisma/postgresql-migrations
        else
            migrations=./prisma/$DATABASE_PROVIDER-migrations
        fi
        PRISMA_MIGRATIONS_DIR=$migrations prisma migrate deploy --schema "./prisma/$DATABASE_PROVIDER-schema.prisma"
    else
        npm run db:deploy
    fi
    if [ $? -ne 0 ]; then
        echo "Migration failed"
        exit 1
    else
        echo "Migration succeeded"
    fi
    if [ "$DOCKER_ENV" != "true" ]; then
        npm run db:generate
        if [ $? -ne 0 ]; then
            echo "Prisma generate failed"
            exit 1
        else
            echo "Prisma generate succeeded"
        fi
    fi
else
    echo "Error: Database provider $DATABASE_PROVIDER invalid."
    exit 1
fi
