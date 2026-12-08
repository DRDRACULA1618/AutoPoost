terraform {
  required_version = ">= 1.2"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "= 7.21.0"
    }
  }
}

provider "oci" {
  region = var.region
}

data "oci_identity_availability_domains" "available" {
  compartment_id = var.tenancy_ocid
}

data "oci_core_images" "ubuntu" {
  compartment_id           = var.compartment_ocid
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "24.04"
  shape                    = "VM.Standard.A1.Flex"
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
  state                    = "AVAILABLE"
}

resource "oci_core_vcn" "autopoost" {
  compartment_id = var.compartment_ocid
  display_name   = "autopoost"
  cidr_blocks    = ["10.20.0.0/16"]
}

resource "oci_core_internet_gateway" "autopoost" {
  compartment_id = var.compartment_ocid
  display_name   = "autopoost"
  enabled        = true
  vcn_id         = oci_core_vcn.autopoost.id
}

resource "oci_core_route_table" "autopoost" {
  compartment_id = var.compartment_ocid
  display_name   = "autopoost"
  vcn_id         = oci_core_vcn.autopoost.id

  route_rules {
    network_entity_id = oci_core_internet_gateway.autopoost.id
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
  }
}

resource "oci_core_security_list" "autopoost" {
  compartment_id = var.compartment_ocid
  display_name   = "autopoost"
  vcn_id         = oci_core_vcn.autopoost.id

  egress_security_rules {
    destination = "0.0.0.0/0"
    protocol    = "all"
  }

  dynamic "ingress_security_rules" {
    for_each = { 22 = var.ssh_source, 80 = "0.0.0.0/0", 443 = "0.0.0.0/0" }

    content {
      source   = ingress_security_rules.value
      protocol = "6"

      tcp_options {
        min = tonumber(ingress_security_rules.key)
        max = tonumber(ingress_security_rules.key)
      }
    }
  }
}

resource "oci_core_subnet" "autopoost" {
  compartment_id    = var.compartment_ocid
  display_name      = "autopoost"
  vcn_id            = oci_core_vcn.autopoost.id
  cidr_block        = "10.20.0.0/24"
  route_table_id    = oci_core_route_table.autopoost.id
  security_list_ids = [oci_core_security_list.autopoost.id]
}

resource "oci_core_instance" "autopoost" {
  compartment_id      = var.compartment_ocid
  availability_domain = var.availability_domain != "" ? var.availability_domain : data.oci_identity_availability_domains.available.availability_domains[0].name
  display_name        = "autopoost"
  shape               = "VM.Standard.A1.Flex"

  shape_config {
    ocpus         = 1
    memory_in_gbs = 6
  }

  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ubuntu.images[0].id
    boot_volume_size_in_gbs = 50
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.autopoost.id
    assign_public_ip = true
  }

  metadata = {
    ssh_authorized_keys = trimspace(var.ssh_public_key)
    user_data           = filebase64("${path.module}/cloud-init.yaml")
  }
}

output "adresse_ip_publique" {
  description = "Adresse à utiliser pour le DNS et la connexion SSH."
  value       = oci_core_instance.autopoost.public_ip
}
