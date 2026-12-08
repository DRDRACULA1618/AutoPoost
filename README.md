# AutoPoost

AutoPoost reçoit un seul fichier vidéo et l’envoie en parallèle aux chaînes YouTube sélectionnées. Chaque chaîne est associée à l’aide de Google OAuth et dispose de son propre statut dans l’historique. Une instance correspond à un espace de travail protégé par un seul mot de passe.

## Essayer en local

Avec Node.js 24 ou une version ultérieure :

```sh
npm ci
npm start
```

Ouvrez http://localhost:3000. Le mode démo propose deux chaînes fictives et simule les transferts. Pour vérifier le parcours d’import et de publication en démo, exécutez `npm test`.

## Associer de vraies chaînes

1. Dans Google Cloud Console, activez **YouTube Data API v3**. Configurez l’écran de consentement OAuth et créez un client OAuth de type **Application Web**.
2. Ajoutez l’URL de redirection autorisée correspondant à votre instance, par exemple `https://autopoost.example.com/auth/google/callback`. Pour un essai local, ajoutez `http://localhost:3000/auth/google/callback`.
3. Si l’application OAuth est en test, ajoutez les comptes Google concernés comme utilisateurs test. Les autorisations hors connexion d’un projet externe en test expirent généralement après sept jours.
4. Copiez `.env.example` dans un fichier `.env` local et renseignez `APP_URL`, `APP_PASSWORD` (16 caractères minimum), `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`. Générez et conservez une clé `APP_SECRET` stable avec cette commande.

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

5. Dans AutoPoost, ouvrez **Chaînes YouTube**, cliquez sur **Associer une chaîne** et choisissez l’identité YouTube à autoriser. Répétez l’opération pour chaque chaîne et vérifiez leurs noms dans la liste.

Avec Node en local en mode YouTube, définissez `APP_URL=http://localhost:3000` dans `.env`, puis lancez `node --env-file=.env src/server.js`. Les jetons de renouvellement sont chiffrés avec `APP_SECRET`. Conservez cette clé avec les sauvegardes et stockez les identifiants dans les secrets de votre hébergeur. Dissocier une chaîne efface son jeton local. Pour révoquer l’autorisation côté Google, utilisez les paramètres de votre compte Google.

Chaque chaîne ciblée nécessite un appel de publication qui consomme une partie du quota du projet Google Cloud. Les vidéos téléversées par certains projets API non audités restent privées même après avoir sélectionné une autre visibilité. Vérifiez cette configuration auprès de Google avant de compter sur une publication publique. L’état « Reçue par YouTube » indique que la plateforme a accepté le fichier. L’encodage, les vérifications et la disponibilité de la vidéo sont gérés ensuite par YouTube Studio.

## Héberger en HTTPS

Pour une installation avec Docker Compose et des certificats HTTPS automatiques, suivez le [guide Oracle Cloud Always Free](DEPLOIEMENT.md).

Le conteneur s’exécute sans privilèges et écoute sur le port 3000. Déployez une seule instance avec un volume persistant monté sur `/data`. Sur un serveur disposant d’un proxy HTTPS, voici les commandes Docker :

```sh
docker build -t autopoost .
docker volume create autopoost-data
docker run -d --restart unless-stopped --name autopoost \
  --env-file .env --mount source=autopoost-data,target=/data \
  -p 127.0.0.1:3000:3000 autopoost
```

Si votre réseau utilise une autorité de certification interne pour le registre npm, fournissez son certificat à la compilation avec `docker build --secret id=npm_ca,src=/chemin/vers/ca.crt -t autopoost .`. Ce certificat sert à vérifier TLS pendant l’installation.

Faites pointer le domaine déclaré dans `APP_URL` vers l’hôte, puis configurez le proxy pour transmettre ce domaine au port 3000. Exemple pour Caddy installé sur l’hôte :

```caddyfile
autopoost.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Prévoyez un volume adapté à la taille des vidéos, aux envois simultanés et à la limite définie par `MAX_VIDEO_MB` (2 048 Mo par défaut). Le proxy doit accepter des requêtes et des délais d’import d’une taille compatible. Le fichier est supprimé une fois tous les transferts terminés. L’historique et les autorisations sont conservés dans SQLite sur le volume, dans des dossiers distincts pour la démo et le mode YouTube. Après un redémarrage, la file reprend les transferts en attente. Pour un transfert interrompu, vérifiez YouTube Studio avant de renvoyer la vidéo afin d’éviter un doublon.
