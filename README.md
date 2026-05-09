# Aeralink — Flux de données Airscan

## Flux complet

ESP32 -> HiveMQ Cloud -> Ingestion -> SQL Server -> API -> Frontend

## Composants

1. **ESP32** — capteur qui publie les mesures via MQTT/TLS
2. **HiveMQ Cloud** — broker MQTT cloud (remplace Mosquitto local)
3. **Ingestion** — service Node.js qui reçoit et stocke les données
4. **SQL Server** — base de données des mesures
5. **API REST** — expose les données via endpoints sécurisés JWT
6. **Frontend** — interface web accessible sur airscan.aeralink.com
