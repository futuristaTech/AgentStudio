# Configurer Agent Studio

Le [modèle commenté](../config/config.example.yaml) décrit les valeurs initiales. Studio lit `config/config.yaml` au démarrage. Git ignore ce fichier privé. Conservez une sauvegarde protégée avec le volume de données.

## Première installation

Depuis la racine du dépôt, lancez ces commandes une seule fois. Choisissez un mot de passe administrateur de 12 caractères minimum et confirmez-le.

```sh
docker compose build
docker run --rm -it --user 0 -v ./config:/app/config agent-studio-studio python scripts/configure.py
docker compose up -d
```

Le script crée le fichier privé à partir du modèle, génère le hachage du mot de passe et le secret de session. Il refuse d’écraser un fichier existant. Si Studio est déjà installé, modifiez le fichier privé puis lancez `docker compose restart studio`.

## Connecter Hermes

Studio peut démarrer seul. Pour exécuter des agents, son conteneur doit joindre l’API Hermes. Pour découvrir les profils, gérer les modèles et utiliser le Kanban, il doit aussi joindre le Dashboard.

Dans **Paramètres → Connexion Hermes**, renseignez les adresses et identifiants, testez puis enregistrez. Les champs enregistrés prennent effet immédiatement et priment sur les champs YAML correspondants, même après redémarrage. Studio chiffre ces réglages à côté de la base SQLite. Après rotation du secret de session, ressaisissez les identifiants dans Studio.

### Où trouver les valeurs

| Option sous `hermes` | Défaut | Valeur à utiliser |
|---|---|---|
| `enabled` | `false` | Passez à `true` pour activer la connexion par YAML. L’URL et la clé de l’agent deviennent obligatoires. |
| `name` | `Hermes` | Nom affiché dans Studio. |
| `agent_url` | vide | URL de base de la passerelle sans `/v1`, par exemple `http://hermes:8642`. |
| `api_key` | vide | Valeur de `API_SERVER_KEY` sur la passerelle Hermes. |
| `dashboard_url` | vide | URL de base du Dashboard ou de son relais, sans `/api`. |
| `dashboard_token` | vide | Valeur de `HERMES_DASHBOARD_SESSION_TOKEN` du Dashboard. Le mot de passe de connexion au navigateur est distinct. |
| `timeout_seconds` | `60` | Délai des requêtes courantes en secondes, entier positif. |
| `auto_sync` | `false` | Active la synchronisation périodique de l’inventaire des profils. |
| `sync_interval_seconds` | `300` | Intervalle entre synchronisations, avec un minimum effectif de 30 secondes. |
| `export_url` | vide | URL de base du [service d’export ZIP](storage.md) facultatif. Laissez vide pour les résultats texte. |
| `export_token` | vide | Même secret que `STUDIO_EXPORT_TOKEN` du service d’export, distinct et d’au moins 32 caractères si une URL est définie. |

**Installation Hermes existante.** Consultez les variables du déploiement Hermes dans son fichier privé ou son gestionnaire de secrets. Dans le déploiement local de ce projet, `local/.env` fournit `HERMES_API_KEY` et `HERMES_DASHBOARD_TOKEN` aux deux services. Ce dossier privé est absent d’un clone Git. Pour un serveur administré par un tiers, demandez-lui les URL et les identifiants par un canal sécurisé.

**Nouvelle installation.** Pour chaque secret que vous gérez, lancez séparément la commande suivante dans un terminal privé. Configurez chaque valeur à la fois sur le service concerné et dans Studio. Générer une valeur dans Studio seul ne modifie pas Hermes.

```sh
docker compose exec studio python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Une valeur YAML telle que `api_key: "${HERMES_API_KEY}"` exige que la variable soit transmise au conteneur `studio` par Compose. Le fichier `.env` de l’hôte sert à l’interpolation Compose. Après modification des variables du conteneur, exécutez `docker compose up -d studio` pour appliquer la nouvelle configuration.

### Réseau et diagnostic

En local, utilisez les noms DNS des services sur un réseau Docker partagé. Avec le relais local, Studio utilise `http://hermes-dashboard:9120` et le navigateur ouvre `http://localhost:9119`. Depuis Studio, `localhost` désigne Studio lui-même. Voir le [test des deux ports et du réseau partagé](../README.fr.md#tester-la-connexion-locale-à-hermes).

À distance, utilisez des URL HTTPS accessibles depuis le conteneur, par exemple `https://agent.example.org` et `https://dashboard.example.org`. Vérifiez que le proxy autorise les routes API et transmet les en-têtes d’authentification.

| Symptôme | Vérification |
|---|---|
| Studio redémarre en boucle | Lancez `docker compose logs --tail 40 studio`. Vérifiez la présence du YAML, les droits de lecture de l’UID 10001 et les champs obligatoires. |
| `ConnectError` | Vérifiez le réseau, le nom du service et le port d’écoute depuis Studio. |
| HTTP 401 ou 403 | Vérifiez la clé de l’agent ou le jeton du Dashboard, les droits et les exigences de session du relais. |
| Le YAML semble ignoré | Vérifiez les réglages web, puis redémarrez Studio après toute modification du fichier. |

## Application et authentification

| Option | Défaut | Rôle et origine |
|---|---|---|
| `application.public_url` | `http://localhost:3010` | Origine publique de Studio dans le navigateur, protocole et port compris. |
| `authentication.mode` | `local` | `local`, `google` ou `both`. Testez `both` avant de désactiver le compte local. |
| `authentication.local.username` | `admin` | Identifiant local à choisir. |
| `authentication.local.password_hash` | vide | Hachage Argon2id généré à l’installation, requis en mode local ou mixte. Voir le [changement de mot de passe](authentication.md). |
| `authentication.session.secret` | vide | Secret généré à l’installation, au moins 32 caractères. Sa rotation invalide les sessions et les identifiants web chiffrés. |
| `authentication.session.expiration_hours` | `24` | Durée de validité de la session en heures. |
| `authentication.session.secure_cookie` | `false` | Activez sous HTTPS. En HTTP local, laissez désactivé. |
| `authentication.google.client_id` | vide | Identifiant d’un client OAuth de type application Web créé dans Google Cloud. |
| `authentication.google.client_secret` | vide | Secret fourni pour ce même client OAuth. |
| `authentication.google.allowed_emails` | `[]` | Adresses vérifiées autorisées, par exemple `["admin@example.org"]`. |
| `authentication.google.allowed_domains` | `[]` | Domaines autorisés sans `@`, par exemple `["example.org"]`. Chaque compte admis obtient les droits administrateur. |

Pour Google, configurez les deux identifiants et au moins une des deux listes. Enregistrez comme URI de redirection exacte la valeur de `application.public_url` suivie de `/api/auth/google/callback`.

## Résultats, historique et workflows

| Option | Défaut | Effet |
|---|---|---|
| `storage.results_path` | `/results` | Dossier interne du conteneur. Pour choisir le dossier hôte, réglez `STUDIO_RESULTS_PATH` dans le `.env` de Compose et autorisez l’écriture à l’UID 10001. |
| `storage.auto_download` | `true` | Récupère les résultats terminés. Pour relancer manuellement, utilisez **Résultats → Synchroniser**. |
| `storage.max_file_size_mb` | `100` | Taille maximale par fichier en Mio, entier positif. |
| `storage.max_execution_size_mb` | `500` | Taille cumulée maximale par exécution en Mio, entier positif. |
| `storage.retention_days` | `0` | Durée de conservation des fichiers en jours. |
| `history.retention_days` | `0` | Durée de conservation de l’historique des exécutions en jours. |
| `workflows.preview_lines` | `3` | Nombre de lignes visibles dans les descriptions repliées, entier positif. |

Les deux durées de conservation sont indépendantes. La valeur `0` désactive la purge correspondante. Une valeur positive entraîne une suppression définitive des éléments trop anciens lors de la maintenance.
