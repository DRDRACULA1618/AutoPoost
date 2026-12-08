# Héberger AutoPoost avec Oracle Cloud Always Free

Une instance Linux gratuite avec un volume persistant peut exécuter AutoPoost et Caddy. AutoPoost utilise Node.js et l’API YouTube. Vous ouvrez l’application à son adresse HTTPS depuis le navigateur de votre choix.

## Créer le serveur et son adresse

1. Dans Oracle Cloud, créez une instance Ubuntu dans votre région principale avec une forme et un volume de démarrage indiqués **Always Free eligible**. Par exemple, si elle est disponible, sélectionnez **VM.Standard.A1.Flex** avec 1 OCPU et 6 Go de RAM. Vérifiez l’estimation avant de créer l’instance. Oracle peut demander une vérification du compte, limiter la capacité disponible ou récupérer des instances gratuites inactives. [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/) · [Ressources Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
2. Attribuez une adresse IP publique à l’instance. Autorisez les ports **TCP 80 et 443** dans le réseau Oracle et dans le pare-feu du serveur. Limitez l’accès SSH à votre adresse IP. Installez Docker Engine et le module Docker Compose pour Ubuntu. [Documentation Docker](https://docs.docker.com/engine/install/ubuntu/)
3. Faites pointer un enregistrement DNS **A** vers l’adresse IP publique du serveur. Vous pouvez utiliser votre propre domaine ou un sous-domaine gratuit DuckDNS. Caddy demande le certificat HTTPS quand le DNS pointe vers l’instance et que ses ports sont joignables. [DuckDNS](https://www.duckdns.org/)

## Lancer la démo protégée

Connectez-vous à l’instance et récupérez la branche GitHub.

```sh
git clone --branch autopoost-web https://github.com/DRDRACULA1618/AutoPoost.git
cd AutoPoost
umask 077
cp -n .env.example .env
```

Modifiez `.env` sur le serveur. Exemple pour un premier essai avec des chaînes fictives.

```dotenv
APP_URL=https://votre-domaine
APP_PASSWORD=
AUTOPOOST_MODE=demo
```

Remplissez `APP_PASSWORD` avec un mot de passe d’au moins 16 caractères. Puis démarrez les services.

```sh
docker compose up -d --build
docker compose ps
```

Ouvrez l’adresse renseignée dans `APP_URL` et connectez-vous. SQLite, les vidéos en transit et les certificats HTTPS utilisent des volumes Docker persistants. Conservez ces volumes pendant les mises à jour.

## Activer YouTube

Activez l’API YouTube Data v3 et créez un client OAuth Google de type **Application Web**. Enregistrez comme URL de redirection la valeur exacte de `APP_URL` suivie de `/auth/google/callback`. Renseignez `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` dans `.env` sur le serveur et conservez une clé `APP_SECRET` stable. Définissez `AUTOPOOST_MODE=youtube`, puis relancez `docker compose up -d`. Connectez-vous à AutoPoost et associez chaque chaîne dans **Chaînes YouTube**. [Configuration OAuth et limites YouTube](README.md#associer-de-vraies-chaînes)
