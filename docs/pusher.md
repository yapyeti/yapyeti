# Events through Pusher

Pusher gives each event to whoever listens to its channel. By default the channel is public and has the name of the
instance. Use private channels when the events carry data of your customers.

## Private channels

`PUSHER_PRIVATE_CHANNELS=true` sends the events of every instance, in its own app and in the global one, to
`private-<instance id>`. Pusher only lets someone listen to a channel that starts with `private-` with a signature made
with the secret of the app. This API does not make it: your server does, after checking who asks.

1. Take the id of the instance from `GET /instance/fetchInstances` (`id`). It does not change with the name.
2. Add to your server the address that signs, as
   [Pusher explains](https://pusher.com/docs/channels/server_api/authorizing-users/), and answer only to those who can
   see that instance.
3. In your page, set that address in `channelAuthorization.endpoint` and subscribe to `private-<instance id>`. You can
   listen to both channels while you change.
4. Set `PUSHER_PRIVATE_CHANNELS=true` and restart the API. From then on nothing goes to the public channel.

To go back, remove the variable and restart.

## What an event has

`event`, `instance`, `data`, `destination`, `date_time`, `sender` and `server_url`. A QR code goes without its image. An event of more than 10 KB is not sent, and the log says so.
