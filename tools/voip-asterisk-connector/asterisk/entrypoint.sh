#!/bin/sh
# Writes the configuration of Asterisk from the environment and starts it.
set -eu
umask 077

fail() {
  echo "Not starting: $1" >&2
  exit 1
}

# check NAME PATTERN HELP: the value goes into a configuration file, so nothing unexpected gets in.
check() {
  eval "value=\${$1:-}"
  [ -z "$value" ] || printf '%s' "$value" | tr '\n' ';' | grep -Eq "^($2)\$" || fail "$1 $3"
}

password='[A-Za-z0-9_.~+/=@%^-]{16,128}'
host='[A-Za-z0-9.-]+(:[0-9]{1,5})?'
word='[A-Za-z0-9_.+@-]{1,128}'

[ -n "${ASTERISK_PASSWORD:-}" ] || fail 'ASTERISK_PASSWORD is empty'
[ -n "${EXTENSION_PASSWORD:-}" ] || fail 'EXTENSION_PASSWORD is empty'
check ASTERISK_PASSWORD "$password" 'needs 16 or more letters, digits or _.~+/=@%^-'
check EXTENSION_PASSWORD "$password" 'needs 16 or more letters, digits or _.~+/=@%^-'
check SIP_PUBLIC_ADDRESS '[A-Za-z0-9.-]+' 'must be an address'
check TRUNK_HOST "$host" 'must be a host, with an optional port'
check TRUNK_USER "$word" 'has unexpected characters'
check TRUNK_PASSWORD '[^;[:space:]]{1,128}' 'cannot have spaces or semicolons'
check TRUNK_CALLER_ID '\+?[0-9]{3,15}' 'must be a number'
# Patterns say the country, also after 00 or 011: 1 and 7 have one digit, the others two or more, and none starts with 0.
number='([0-9]{3,15}|_(00|011)?([17]|[2-689][0-9])[0-9XZN]{1,13})'
check TRUNK_ALLOWED "$number( $number)*" 'must be numbers, or patterns of fixed length that start with _ and the country, separated by spaces'
check RETELL_API_KEY "$word" 'has unexpected characters'
check RETELL_AGENT_ID "$word" 'has unexpected characters'
check RETELL_SIP_HOST "$host" 'must be a host, with an optional port'
check RETELL_SIP_TRANSPORT 'tcp|udp' 'must be tcp or udp'
[ -z "${TRUNK_ALLOWED:-}" ] || [ -n "${TRUNK_HOST:-}" ] || fail 'TRUNK_ALLOWED needs TRUNK_HOST'

export WHATSAPP_ROUTE="${WHATSAPP_ROUTE:-100}"
export RETELL_API_URL="${RETELL_API_URL:-https://api.retellai.com}"
export RETELL_SIP_HOST="${RETELL_SIP_HOST:-sip.retellai.com}"
export RETELL_SIP_TRANSPORT="${RETELL_SIP_TRANSPORT:-tcp}"

cd /etc/asterisk
cp /usr/share/asterisk-conf/*.conf .
# Asterisk reports an error for each of these if it is missing. Empty means default values.
touch acl.conf ccss.conf cel.conf features.conf manager.conf pjproject.conf stasis.conf udptl.conf websocket_client.conf
mkdir -p /var/lib/asterisk/keys

cat > ari.conf <<END
[general]
enabled=yes
auth_realm=Asterisk
[evolution]
type=user
read_only=no
password=$ASTERISK_PASSWORD
END

transport() {
  echo "[transport-$1]
type=transport
protocol=$1
bind=0.0.0.0:5060"
  if [ -n "${SIP_PUBLIC_ADDRESS:-}" ]; then
    echo "external_media_address=$SIP_PUBLIC_ADDRESS
external_signaling_address=$SIP_PUBLIC_ADDRESS"
  fi
}

# Lines we only call out through. No call can come in: nobody is identified as them, and their context is empty.
outgoing_line() {
  echo "[$1]
type=endpoint
context=closed
identify_by=ip
disallow=all
allow=g722,alaw,ulaw
direct_media=no
rtp_symmetric=yes
force_rport=yes"
}

{
  # An INVITE that nobody answers ends in 12.8 seconds (32 by default), for each address of the provider. If they were
  # more than the 30 that a phone rings, a provider that is down would look like a phone that nobody picks up. Two fit.
  echo "[system]
type=system
timer_t1=200
timer_b=12800"

  transport udp
  transport tcp

  echo "[100]
type=endpoint
context=phones
disallow=all
allow=g722,alaw,ulaw
auth=100
aors=100
identify_by=username
direct_media=no
rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes
rtp_timeout=60
rtp_timeout_hold=600
[100]
type=auth
auth_type=userpass
username=100
password=$EXTENSION_PASSWORD
[100]
type=aor
max_contacts=1
remove_existing=yes"

  if [ -n "${TRUNK_HOST:-}" ]; then
    outgoing_line trunk
    # Hangs up a phone that went away without saying it, as with the extension.
    echo "rtp_timeout=60
rtp_timeout_hold=600"
    # `From` has the account, so the number goes in P-Asserted-Identity. The dialplan sets it before each Dial.
    [ -z "${TRUNK_CALLER_ID:-}" ] || echo "send_pai=yes"
    if [ -n "${TRUNK_USER:-}" ]; then
      echo "from_user=$TRUNK_USER
outbound_auth=trunk"
    fi
    echo "aors=trunk
[trunk]
type=aor
contact=sip:$TRUNK_HOST"
    [ -z "${TRUNK_USER:-}" ] || echo "[trunk]
type=auth
auth_type=userpass
username=$TRUNK_USER
password=${TRUNK_PASSWORD:-}"
  fi

  if [ -n "${RETELL_API_KEY:-}" ]; then
    outgoing_line retell
    echo "transport=transport-$RETELL_SIP_TRANSPORT"
  fi
} > pjsip.conf

{
  echo '[outbound]'
  # `i`: no redirects. `L`: one hour at most, in case a phone goes away without hanging up.
  for number in ${TRUNK_ALLOWED:-}; do
    # The provider sees our number, never the one of the person on WhatsApp.
    echo "exten => $number,1,Set(CALLERID(all)=${TRUNK_CALLER_ID:-${TRUNK_USER:-}})
 same => n,Dial(PJSIP/\${EXTEN}@trunk,60,iL(3600000))
 same => n,Hangup()"
  done

  # The phones that take over a WhatsApp call. The connector says how long they may ring and last, and reads how it went
  # from a global variable. `L` is what ends the call to the phone if the connector dies: without it, or over an hour, nothing
  # is dialled.
  echo '[whatsapp-transfer]'
  for number in ${TRUNK_ALLOWED:-}; do
    echo "exten => $number,1,GotoIf(\$[0\${WHATSAPP_MAX_MS} < 1 | 0\${WHATSAPP_MAX_MS} > 3600000 | 0\${WHATSAPP_RING_SECONDS} < 1 | 0\${WHATSAPP_RING_SECONDS} > 60]?limits)
 same => n,Set(CALLERID(all)=${TRUNK_CALLER_ID:-${TRUNK_USER:-}})
 same => n,Dial(PJSIP/\${EXTEN}@trunk,\${WHATSAPP_RING_SECONDS},iU(whatsapp-transfer-answered^\${CHANNEL(uniqueid)})L(\${WHATSAPP_MAX_MS}))
 same => n,Set(GLOBAL(WHATSAPP_TRANSFER_\${CHANNEL(uniqueid)})=\${DIALSTATUS})
 same => n,Hangup()
 same => n(limits),Set(GLOBAL(WHATSAPP_TRANSFER_\${CHANNEL(uniqueid)})=NOLIMITS)
 same => n,Hangup()"
  done
  # Any other number. Without this, Asterisk would write it in the log.
  echo "exten => i,1,Set(GLOBAL(WHATSAPP_TRANSFER_\${CHANNEL(uniqueid)})=NOTALLOWED)
 same => n,Hangup()"
} > outbound.conf

exec asterisk -f
