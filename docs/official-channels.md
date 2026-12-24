# Official channels (Meta and EvoHub)

## The token of an instance

The `token` of an instance is also its key in this API: it goes in the `apikey` header. With Meta it is the access token
of Meta, which the numbers of one app can share. With EvoHub it is the token of the channel in the hub.

**Whoever has a token that several numbers share controls all of them** in this API: they can read their messages, send
as them and change their settings. So:

* Give it only to someone who may use all those numbers.
* To give someone a single number, create its instance with a token of its own. With Meta it can be the one of another
  system user that only has that number. With EvoHub, the one of a channel that only has that number.

When an instance is created with a token that another one of these channels has, the log says which ones share it, and
says it again each time the API starts. A token that an instance of Baileys or of the Evolution channel has is refused
with a 400, and so is any repeated token when the new instance is of one of those two.
