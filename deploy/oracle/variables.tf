variable "region" {
  description = "Identifiant de la région principale du compte Oracle, par exemple eu-paris-1."
  type        = string
}

variable "tenancy_ocid" {
  description = "OCID du compte Oracle Cloud."
  type        = string
}

variable "compartment_ocid" {
  description = "OCID du compartiment qui héberge le serveur. Pour le compartiment racine, reprenez l’OCID du compte."
  type        = string
}

variable "availability_domain" {
  description = "Domaine de disponibilité Oracle. Laissez vide pour sélectionner le premier domaine."
  type        = string
  default     = ""
}

variable "ssh_public_key" {
  description = "Contenu de la clé SSH publique à autoriser pour le compte ubuntu."
  type        = string

  validation {
    condition     = can(regex("^(ssh-ed25519|ssh-rsa) [A-Za-z0-9+/]+={0,2}( [^\\r\\n]+)?$", trimspace(var.ssh_public_key)))
    error_message = "Indiquez une clé publique OpenSSH Ed25519 ou RSA sur une seule ligne."
  }
}

variable "ssh_source" {
  description = "Votre adresse IPv4 publique suivie de /32 pour limiter l’accès SSH."
  type        = string

  validation {
    condition     = can(cidrnetmask(var.ssh_source)) && can(regex("/32$", var.ssh_source))
    error_message = "Indiquez une seule adresse IPv4 au format CIDR /32."
  }
}
