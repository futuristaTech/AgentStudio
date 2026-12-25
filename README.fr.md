# Agent Studio

Application auto-hébergée pour organiser les projets, construire des workflows et suivre les exécutions. Un seul administrateur. Hermes est facultatif au démarrage.

Consultez le [guide de configuration](docs/configuration.fr.md) pour trouver les clés Hermes, régler l’authentification et vérifier chaque option du [modèle YAML](config/config.example.yaml).

## Installation initiale

Depuis le répertoire du projet, exécutez les commandes suivantes avec Docker Compose. Saisissez deux fois un mot de passe d’au moins douze caractères.

```sh
docker compose build
docker run --rm -it --user 0 -v ./config:/app/config agent-studio-studio python scripts/configure.py
docker compose up -d
```

Ouvrez [Agent Studio](http://localhost:3010) avec l’identifiant **admin**. Les deux premières commandes servent à l’installation. Pour les démarrages suivants, utilisez `docker compose up -d`.

Le fichier privé `config/config.yaml` contient les paramètres et secrets. Sous Linux, l’initialisation réserve sa lecture à l’utilisateur du conteneur (UID 10001). Utilisez un éditeur avec les droits appropriés. Après modification, exécutez `docker compose restart studio`.

## Connecter Hermes

Ouvrez **Paramètres → Connexion Hermes**. Indiquez l’URL de l’API et sa clé, puis éventuellement l’URL et le jeton du Dashboard pour découvrir les profils. Testez et enregistrez. Les réglages web prennent effet immédiatement et priment sur le YAML. Ils sont chiffrés dans le volume de données avec une clé dérivée du secret de session. Après rotation de ce secret, ressaisissez les identifiants. Sans Hermes, les brouillons de l’éditeur restent disponibles dans le navigateur.

### Tester la connexion locale à Hermes

**L’API Hermes doit être accessible depuis le conteneur `studio` pour exécuter les agents.** Le Dashboard est nécessaire pour les profils et le Kanban. Dans Studio, `localhost` désigne le conteneur Studio lui-même.

Pour un test local avec Docker Compose, vérifiez que Studio, Hermes et le Dashboard partagent un réseau Docker. Dans notre exemple, Studio crée `agent-studio_default` au démarrage. Le projet Hermes rejoint ce réseau en le déclarant comme externe. Utilisez `http://hermes:8642` pour l’API et `http://hermes-dashboard:9120` pour le relais interne du Dashboard. Si vous n’utilisez pas ce relais, adaptez l’adresse et le port à votre installation.

Depuis la racine du projet, vérifiez la liste des conteneurs puis testez les deux ports depuis Studio.

```sh
docker network inspect agent-studio_default --format '{{range .Containers}}{{println .Name}}{{end}}'
docker compose exec -T studio python - <<'PY'
import socket
for host, port in [('hermes', 8642), ('hermes-dashboard', 9120)]:
    with socket.create_connection((host, port), timeout=5):
        print(f'{host}:{port} OK')
PY
```

La première commande doit afficher les trois conteneurs. Si les deux ports répondent `OK`, lancez le test dans **Paramètres → Connexion Hermes** pour vérifier les clés et les réponses des API.

**Pour deux projets indépendants**, créez une fois un réseau dédié avec `docker network create studio-hermes`. Déclarez-le dans les deux fichiers Compose avec `external: true` et `name: studio-hermes`, puis rattachez les trois services à ce réseau. Les projets peuvent alors démarrer dans n’importe quel ordre sans publier les ports Hermes sur l’hôte. Remplacez `agent-studio_default` par `studio-hermes` dans la commande de vérification.

## Données

Deux volumes Docker distincts conservent la base et les résultats. Pour stocker les résultats sur l’hôte, indiquez `STUDIO_RESULTS_PATH` dans `.env` et donnez à l’UID 10001 le droit d’écriture dans ce dossier. Sauvegardez les volumes et la configuration. Évitez `docker compose down -v`, qui supprime les volumes du projet. Les bases antérieures à la version 1 sont incompatibles.

Consultez les guides [authentification](docs/authentication.md), [stockage](docs/storage.md) et [API](docs/api.md).
